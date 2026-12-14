-- Phase 5 P0 castling transit-square type repair.
--
-- PostgreSQL resolves sign(integer) as double precision. The engine helper
-- public.ns_chess_square accepts integer arguments only, so the castling
-- transit-square call in the deployed P0 move function fails before it can
-- validate castling. Keep this as a forward migration: 20260914 is deployed.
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
      intermediate_square := public.ns_chess_square((from_file + sign(file_delta))::integer, from_rank);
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

-- Preserve the helper and RPC privilege boundary after replacing the body.
revoke all on function public.ns_chess_apply_move(text, text) from public;
commit;