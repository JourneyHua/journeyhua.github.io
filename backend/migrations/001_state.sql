CREATE TABLE IF NOT EXISTS portfolio_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
