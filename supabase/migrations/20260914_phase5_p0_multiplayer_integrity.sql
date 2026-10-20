-- Phase 5 P0 multiplayer integrity.
-- Apply after 20260912_multiplayer_fen_en_passant_contract.sql.
--
-- This forward migration keeps the Phase 4 authority boundary intact while:
--   * preserving the opponent's castling rights after castling;
--   * rejecting promotion suffixes on non-pawn moves;
--   * enforcing the existing pre-move-two abort rule on the server; and
--   * settling mandatory terminal board states in the move transaction.

begin;

create or replace function public.ns_chess_apply_move(p_fen text, p_uci text)
returns jsonb
language plpgsql
as $$
declare
  state jsonb := public.ns_chess_parse_fen(p_fen);
  board jsonb := state -> 'board';
  from_square text := lower(substr(trim(p_uci), 1, 2));
  to_square text := lower(substr(trim(p_uci), 3, 2));
  promotion text := nullif(lower(substr(trim(p_uci), 5, 1)), '');
  piece text := board ->> from_square;
  target_piece text := board ->> to_square;
  color text;
  opponent text;
  from_file integer;
  from_rank integer;
  to_file integer;
  to_rank integer;
  file_delta integer;
  rank_delta integer;
  direction integer;
  capture_square text := to_square;
  rook_from text;
  rook_to text;
  intermediate_square text;
  moved_piece text;
  castling text := state ->> 'castling';
  ep_square text := state ->> 'ep';
  next_ep text := '-';
  halfmove integer := (state ->> 'halfmove')::integer;
  fullmove integer := (state ->> 'fullmove')::integer;
  king_square text;
  next_turn text;
begin
  if trim(coalesce(p_uci, '')) !~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then raise exception 'Move notation is invalid'; end if;
  if from_square = to_square then raise exception 'Move must change squares'; end if;
  if piece is null then raise exception 'Source square is empty'; end if;
  color := public.ns_chess_piece_color(piece);
  opponent := case when color = 'w' then 'b' else 'w' end;
  if color <> state ->> 'turn' then raise exception 'It is not this side''s turn'; end if;
  if target_piece is not null and public.ns_chess_piece_color(target_piece) = color then raise exception 'A move cannot capture a friendly piece'; end if;
  if target_piece is not null and upper(target_piece) = 'K' then raise exception 'A king cannot be captured'; end if;
  if promotion is not null and upper(piece) <> 'P' then raise exception 'Only a pawn may promote'; end if;
  from_file := public.ns_chess_square_file(from_square); from_rank := public.ns_chess_square_rank(from_square);
  to_file := public.ns_chess_square_file(to_square); to_rank := public.ns_chess_square_rank(to_square);
  file_delta := to_file - from_file; rank_delta := to_rank - from_rank;

  if upper(piece) = 'P' then
    direction := case when color = 'w' then 1 else -1 end;
    if file_delta = 0 and target_piece is null and rank_delta = direction then
      null;
    elsif file_delta = 0 and target_piece is null and rank_delta = 2 * direction
      and from_rank = (case when color = 'w' then 2 else 7 end)
      and board ->> public.ns_chess_square(from_file, from_rank + direction) is null then
      next_ep := public.ns_chess_square(from_file, from_rank + direction);
    elsif abs(file_delta) = 1 and rank_delta = direction then
      if target_piece is null then
        if ep_square <> to_square then raise exception 'Pawn capture is invalid'; end if;
        capture_square := public.ns_chess_square(to_file, from_rank);
        if (board ->> capture_square) <> (case when color = 'w' then 'p' else 'P' end) then raise exception 'En-passant capture is invalid'; end if;
        board := board - capture_square;
      end if;
    else
      raise exception 'Pawn move is invalid';
    end if;
    if to_rank = (case when color = 'w' then 8 else 1 end) and promotion is null then raise exception 'Promotion piece is required'; end if;
    if to_rank <> (case when color = 'w' then 8 else 1 end) and promotion is not null then raise exception 'Unexpected promotion piece'; end if;
  elsif upper(piece) = 'N' then
    if not (abs(file_delta) = 1 and abs(rank_delta) = 2 or abs(file_delta) = 2 and abs(rank_delta) = 1) then raise exception 'Knight move is invalid'; end if;
  elsif upper(piece) in ('B', 'R', 'Q') then
    if upper(piece) = 'B' and abs(file_delta) <> abs(rank_delta) then raise exception 'Bishop move is invalid'; end if;
    if upper(piece) = 'R' and file_delta <> 0 and rank_delta <> 0 then raise exception 'Rook move is invalid'; end if;
    if upper(piece) = 'Q' and not (file_delta = 0 or rank_delta = 0 or abs(file_delta) = abs(rank_delta)) then raise exception 'Queen move is invalid'; end if;
    if not public.ns_chess_path_clear(board, from_square, to_square) then raise exception 'A piece blocks this move'; end if;
  elsif upper(piece) = 'K' then
    if abs(file_delta) <= 1 and abs(rank_delta) <= 1 then
      null;
    elsif rank_delta = 0 and abs(file_delta) = 2 then
      if color = 'w' and from_square <> 'e1' then raise exception 'Castling origin is invalid'; end if;
      if color = 'b' and from_square <> 'e8' then raise exception 'Castling origin is invalid'; end if;
      if (color = 'w' and to_square not in ('g1', 'c1'))
         or (color = 'b' and to_square not in ('g8', 'c8')) then
        raise exception 'Castling destination is invalid';
      end if;
      if to_file > from_file and strpos(coalesce(nullif(castling, '-'), ''), case when color = 'w' then 'K' else 'k' end) = 0 then raise exception 'Kingside castling is unavailable'; end if;
      if to_file < from_file and strpos(coalesce(nullif(castling, '-'), ''), case when color = 'w' then 'Q' else 'q' end) = 0 then raise exception 'Queenside castling is unavailable'; end if;
      rook_from := case when to_file > from_file then (case when color = 'w' then 'h1' else 'h8' end) else (case when color = 'w' then 'a1' else 'a8' end) end;
      rook_to := case when to_file > from_file then public.ns_chess_square(to_file - 1, from_rank) else public.ns_chess_square(to_file + 1, from_rank) end;
      if public.ns_chess_is_attacked(board, from_square, opponent) then raise exception 'Cannot castle out of check'; end if;
      if (board ->> rook_from) is distinct from (case when color = 'w' then 'R' else 'r' end) then raise exception 'Castling rook is missing'; end if;
      if not public.ns_chess_path_clear(board, from_square, rook_from) then raise exception 'Castling path is blocked'; end if;
      intermediate_square := public.ns_chess_square(from_file + sign(file_delta), from_rank);
      if public.ns_chess_is_attacked((board - from_square) || jsonb_build_object(intermediate_square, piece), intermediate_square, opponent) then raise exception 'Cannot castle through check'; end if;
      board := board - rook_from || jsonb_build_object(rook_to, board ->> rook_from);
    else
      raise exception 'King move is invalid';
    end if;
  else
    raise exception 'Piece is invalid';
  end if;

  board := board - from_square - to_square;
  moved_piece := case when promotion is null then piece else case when color = 'w' then upper(promotion) else lower(promotion) end end;
  board := board || jsonb_build_object(to_square, moved_piece);

  if upper(piece) = 'K' then
    if color = 'w' then castling := replace(replace(castling, 'K', ''), 'Q', ''); else castling := replace(replace(castling, 'k', ''), 'q', ''); end if;
  elsif upper(piece) = 'R' then
    if from_square = 'a1' then castling := replace(castling, 'Q', ''); elsif from_square = 'h1' then castling := replace(castling, 'K', ''); elsif from_square = 'a8' then castling := replace(castling, 'q', ''); elsif from_square = 'h8' then castling := replace(castling, 'k', ''); end if;
  end if;
  if target_piece is not null and upper(target_piece) = 'R' then
    if to_square = 'a1' then castling := replace(castling, 'Q', ''); elsif to_square = 'h1' then castling := replace(castling, 'K', ''); elsif to_square = 'a8' then castling := replace(castling, 'q', ''); elsif to_square = 'h8' then castling := replace(castling, 'k', ''); end if;
  end if;
  if castling = '' then castling := '-'; end if;
  if upper(piece) = 'P' or target_piece is not null or capture_square <> to_square then halfmove := 0; else halfmove := halfmove + 1; end if;
  if color = 'b' then fullmove := fullmove + 1; end if;
  next_turn := opponent;
  king_square := public.ns_chess_find_king(board, color);
  if king_square is null or public.ns_chess_is_attacked(board, king_square, opponent) then raise exception 'Move leaves king in check'; end if;
  return jsonb_build_object(
    'fen', public.ns_chess_board_fen(board, next_turn, castling, next_ep, halfmove, fullmove),
    'board', board,
    'turn', next_turn,
    'castling', castling,
    'ep', next_ep,
    'halfmove', halfmove,
    'fullmove', fullmove
  );
end;
$$;

create or replace function public.save_game_challenge_position(
  p_code text,
  p_fen text,
  p_moves jsonb,
  p_status text default 'active',
  p_move_applied boolean default false,
  p_expected_revision bigint default null
)
returns jsonb
language plpgsql
security definer set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  found public.game_challenges;
  active_user_id uuid;
  actor_color text;
  existing_count integer;
  submitted_count integer;
  board_move_count integer;
  move_index integer;
  new_item text;
  active_draw_offer text := '';
  completion_result text;
  completion_termination text;
  applied jsonb;
  terminal_state text;
  elapsed_ms bigint;
  remaining_ms bigint;
begin
  if current_user_id is null then raise exception 'Sign in to save a friend game'; end if;
  perform public.expire_game_challenges();
  select * into found from public.game_challenges where code = upper(trim(p_code)) for update;
  if found.id is null then raise exception 'Challenge not found'; end if;
  if current_user_id <> found.creator_id and current_user_id <> found.opponent_id then raise exception 'You are not in this game'; end if;
  -- A duplicate or delayed terminal request cannot settle or mutate a game
  -- twice. Return the already-authoritative result to either participant.
  if found.status = 'completed' then return public.challenge_payload(found); end if;
  if found.status <> 'active' then raise exception 'This challenge is not ready to play'; end if;
  if p_expected_revision is not null and p_expected_revision <> found.revision then raise exception 'This game changed on another device. Reconnecting...' using errcode = '40001'; end if;
  if jsonb_typeof(coalesce(p_moves, '[]'::jsonb)) <> 'array' or length(coalesce(p_fen, '')) < 8 or length(p_fen) > 256 then raise exception 'Game state is invalid'; end if;
  existing_count := jsonb_array_length(found.moves);
  submitted_count := jsonb_array_length(p_moves);
  select count(*) into board_move_count
  from jsonb_array_elements_text(coalesce(found.moves, '[]'::jsonb)) as item(value)
  where item.value ~ '^[a-h][1-8][a-h][1-8][qrbn]?$';
  if submitted_count < existing_count or submitted_count > existing_count + 1 then raise exception 'Game history must advance one action at a time'; end if;
  if existing_count > 0 then
    for move_index in 0..existing_count - 1 loop
      if found.moves -> move_index is distinct from p_moves -> move_index then raise exception 'Game history changed on another device. Reconnecting...' using errcode = '40001'; end if;
      new_item := found.moves ->> move_index;
      if new_item ~ '^__draw_offer:[wb]$' then active_draw_offer := new_item; elsif new_item in ('__draw_decline', '__draw_accept') then active_draw_offer := ''; end if;
    end loop;
  end if;
  if submitted_count = existing_count then
    if p_fen <> found.fen or p_status <> 'active' or p_move_applied then raise exception 'Game update did not contain a new action'; end if;
    return public.challenge_payload(found);
  end if;
  new_item := p_moves ->> existing_count;
  actor_color := case when current_user_id = found.creator_id then found.creator_color else case when found.creator_color = 'w' then 'b' else 'w' end end;

  if new_item ~ '^[a-h][1-8][a-h][1-8][qrbn]?$' then
    if not p_move_applied or p_status not in ('active', 'completed') then raise exception 'A board move must be submitted as an active turn'; end if;
    active_user_id := case when found.active_color = found.creator_color then found.creator_id else found.opponent_id end;
    if active_user_id is distinct from current_user_id then raise exception 'It is not your turn'; end if;
    applied := public.ns_chess_apply_move(found.fen, new_item);
    if applied ->> 'fen' <> p_fen then raise exception 'Server position does not match the submitted move'; end if;
    if found.clock <> 'none' then
      elapsed_ms := greatest(0, floor(extract(epoch from now() - coalesce(found.turn_started_at, now())) * 1000));
      remaining_ms := case when found.active_color = 'w' then greatest(0, found.white_ms - elapsed_ms) else greatest(0, found.black_ms - elapsed_ms) end;
      if remaining_ms = 0 then
        update public.game_challenges set white_ms = case when found.active_color = 'w' then 0 else white_ms end, black_ms = case when found.active_color = 'b' then 0 else black_ms end, revision = revision + 1, updated_at = now() where id = found.id returning * into found;
        select * into found from public.finalize_game_challenge(found.id, case when found.active_color = 'w' then 'black' else 'white' end, 'timeout');
        return public.challenge_payload(found);
      end if;
      update public.game_challenges set white_ms = case when found.active_color = 'w' then remaining_ms + increment_ms else white_ms end, black_ms = case when found.active_color = 'b' then remaining_ms + increment_ms else black_ms end, active_color = case when found.active_color = 'w' then 'b' else 'w' end, turn_started_at = now(), fen = p_fen, moves = p_moves, revision = revision + 1, updated_at = now() where id = found.id returning * into found;
    else
      update public.game_challenges set active_color = case when found.active_color = 'w' then 'b' else 'w' end, fen = p_fen, moves = p_moves, revision = revision + 1, updated_at = now() where id = found.id returning * into found;
    end if;

    -- A mandatory board result is part of this move transaction. The client
    -- may request completion, but it is never required for authoritative
    -- checkmate or a server-detectable draw.
    terminal_state := public.ns_chess_position_status(p_fen);
    if terminal_state = 'checkmate' then
      completion_result := case when (applied ->> 'turn') = 'w' then 'black' else 'white' end;
      completion_termination := 'checkmate';
    elsif terminal_state = 'stalemate' then
      completion_result := 'draw';
      completion_termination := 'stalemate';
    elsif (public.ns_chess_parse_fen(p_fen) ->> 'halfmove')::integer >= 100 then
      completion_result := 'draw';
      completion_termination := 'fifty-move rule';
    elsif public.ns_chess_insufficient_material(p_fen) then
      completion_result := 'draw';
      completion_termination := 'insufficient material';
    elsif public.ns_chess_threefold_repetition(p_moves) then
      completion_result := 'draw';
      completion_termination := 'threefold repetition';
    elsif p_status = 'completed' then
      raise exception 'The submitted position is not terminal';
    end if;
    if completion_result is not null then
      select * into found from public.finalize_game_challenge(found.id, completion_result, completion_termination);
    end if;
    return public.challenge_payload(found);
  end if;

  if p_fen <> found.fen or p_move_applied then raise exception 'Only a legal board move may change the position'; end if;
  if new_item ~ '^__draw_offer:[wb]$' then
    if p_status <> 'active' or split_part(new_item, ':', 2) <> actor_color then raise exception 'Draw offer is invalid'; end if;
  elsif new_item = '__draw_decline' then
    if p_status <> 'active' or active_draw_offer = '' or split_part(active_draw_offer, ':', 2) = actor_color then raise exception 'There is no draw offer to decline'; end if;
  elsif new_item = '__draw_accept' then
    if p_status <> 'completed' or active_draw_offer = '' or split_part(active_draw_offer, ':', 2) = actor_color then raise exception 'There is no draw offer to accept'; end if;
    completion_result := 'draw';
    completion_termination := 'draw agreement';
  elsif new_item ~ '^__resign:[wb]$' then
    if p_status <> 'completed' or split_part(new_item, ':', 2) <> actor_color then raise exception 'Resignation is invalid'; end if;
    completion_result := case when actor_color = 'w' then 'black' else 'white' end;
    completion_termination := 'resignation';
  elsif new_item = '__abort' then
    if p_status <> 'completed' or board_move_count >= 2 then raise exception 'Abort is only available before move 2'; end if;
    completion_result := 'aborted';
    completion_termination := 'aborted';
  elsif new_item ~ '^__result:(white|black|draw|aborted):[a-z_]+$' then
    if p_status <> 'completed' then raise exception 'Game result is invalid'; end if;
    terminal_state := public.ns_chess_position_status(found.fen);
    if split_part(new_item, ':', 2) in ('white', 'black') then
      if terminal_state <> 'checkmate'
          or split_part(new_item, ':', 2) <> (case when (public.ns_chess_parse_fen(found.fen) ->> 'turn') = 'w' then 'black' else 'white' end) then
        raise exception 'Checkmate result is not server-confirmed';
      end if;
      completion_termination := 'checkmate';
    elsif split_part(new_item, ':', 2) = 'draw' then
      if terminal_state = 'stalemate' then completion_termination := 'stalemate';
      elsif (public.ns_chess_parse_fen(found.fen) ->> 'halfmove')::integer >= 100 then completion_termination := 'fifty-move rule';
      elsif public.ns_chess_insufficient_material(found.fen) then completion_termination := 'insufficient material';
      elsif public.ns_chess_threefold_repetition(found.moves) then completion_termination := 'threefold repetition';
      else raise exception 'Draw result is not server-confirmed';
      end if;
    elsif split_part(new_item, ':', 2) = 'aborted' then
      if board_move_count >= 2 then raise exception 'Abort is only available before move 2'; end if;
      completion_termination := 'aborted';
    else
      raise exception 'Game result is invalid';
    end if;
    completion_result := split_part(new_item, ':', 2);
  else
    raise exception 'Client-supplied result actions are not accepted';
  end if;

  update public.game_challenges set moves = p_moves, revision = revision + 1, updated_at = now() where id = found.id returning * into found;
  if p_status = 'completed' then select * into found from public.finalize_game_challenge(found.id, completion_result, completion_termination); end if;
  return public.challenge_payload(found);
end;
$$;

-- The production database has direct anon grants in addition to PostgreSQL's
-- PUBLIC grant. Revoke both explicitly; a PUBLIC revoke does not remove a
-- direct role ACL. These helpers are called by owner-executed RPCs/triggers.
revoke all on function public.ns_chess_apply_move(text, text) from public, anon, authenticated;
revoke all on function public.save_game_challenge_position(text, text, jsonb, text, boolean, bigint) from public, anon, authenticated;
grant execute on function public.save_game_challenge_position(text, text, jsonb, text, boolean, bigint) to authenticated;
revoke all on function public.finalize_game_challenge(uuid, text, text) from public, anon, authenticated;
revoke all on function public.expire_game_challenges() from public, anon, authenticated;
revoke all on function public.challenge_payload(public.game_challenges) from public, anon, authenticated;

commit;
