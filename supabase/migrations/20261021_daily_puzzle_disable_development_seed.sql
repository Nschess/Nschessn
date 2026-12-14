-- Stop the three legacy development/E2E sample puzzles from being assigned
-- to new users. Retain both the catalog rows and any existing assignments.
-- Fail closed if an operator has repurposed one of the reserved fixture keys.

do $$
begin
  if to_regclass('private.daily_puzzle_catalog') is null then
    raise exception 'Daily Puzzle catalog is missing; verify migration history before applying fixture retirement';
  end if;

  if exists (
    select 1
    from private.daily_puzzle_catalog as catalog
    where catalog.catalog_key in (
      'dailydevA4k9Q2mX7pL',
      'dailydevB8rT1vN6cWq',
      'dailydevC3yH7sP5dKe'
    )
    and not (
      (catalog.catalog_key = 'dailydevA4k9Q2mX7pL'
        and catalog.starting_fen = '7k/5Q2/7K/8/8/8/8/8 w - - 0 1'
        and catalog.solution_uci = array['f7g7']::text[]
        and catalog.difficulty = 'Beginner'
        and catalog.reward_xp = 10
        and catalog.public_prompt = 'Find the forcing finish.'
        and catalog.public_theme = 'Mate pattern')
      or (catalog.catalog_key = 'dailydevB8rT1vN6cWq'
        and catalog.starting_fen = '6k1/8/5QK1/8/8/8/8/8 w - - 0 1'
        and catalog.solution_uci = array['f6g7']::text[]
        and catalog.difficulty = 'Intermediate'
        and catalog.reward_xp = 16
        and catalog.public_prompt = 'Calculate the final move.'
        and catalog.public_theme = 'King safety')
      or (catalog.catalog_key = 'dailydevC3yH7sP5dKe'
        and catalog.starting_fen = '8/8/8/8/8/7k/5q2/7K b - - 0 1'
        and catalog.solution_uci = array['f2h2']::text[]
        and catalog.difficulty = 'Advanced'
        and catalog.reward_xp = 22
        and catalog.public_prompt = 'Find the decisive check.'
        and catalog.public_theme = 'Back-rank net')
    )
  ) then
    raise exception 'A reserved Daily Puzzle fixture key has different content; manual review required';
  end if;

  update private.daily_puzzle_catalog as catalog
  set enabled = false
  where catalog.enabled
    and (
      (catalog.catalog_key = 'dailydevA4k9Q2mX7pL'
        and catalog.starting_fen = '7k/5Q2/7K/8/8/8/8/8 w - - 0 1'
        and catalog.solution_uci = array['f7g7']::text[]
        and catalog.difficulty = 'Beginner'
        and catalog.reward_xp = 10
        and catalog.public_prompt = 'Find the forcing finish.'
        and catalog.public_theme = 'Mate pattern')
      or (catalog.catalog_key = 'dailydevB8rT1vN6cWq'
        and catalog.starting_fen = '6k1/8/5QK1/8/8/8/8/8 w - - 0 1'
        and catalog.solution_uci = array['f6g7']::text[]
        and catalog.difficulty = 'Intermediate'
        and catalog.reward_xp = 16
        and catalog.public_prompt = 'Calculate the final move.'
        and catalog.public_theme = 'King safety')
      or (catalog.catalog_key = 'dailydevC3yH7sP5dKe'
        and catalog.starting_fen = '8/8/8/8/8/7k/5q2/7K b - - 0 1'
        and catalog.solution_uci = array['f2h2']::text[]
        and catalog.difficulty = 'Advanced'
        and catalog.reward_xp = 22
        and catalog.public_prompt = 'Find the decisive check.'
        and catalog.public_theme = 'Back-rank net')
    );
end;
$$;
