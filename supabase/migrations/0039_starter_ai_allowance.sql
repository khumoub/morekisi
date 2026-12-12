-- Starter: 1,000 AI requests a month instead of 300, so a shop sending ~15 messages a day keeps the
-- AI all month. Only changed if it's still the original 300 (an allowance set by hand is kept).
update plans set ai_calls = 1000 where code = 'starter' and ai_calls = 300;
