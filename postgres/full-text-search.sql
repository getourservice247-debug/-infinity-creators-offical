ALTER TABLE ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS search_vector tsvector;

UPDATE ai_knowledge_documents
SET search_vector =
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(content, '')), 'B');

CREATE INDEX IF NOT EXISTS idx_ai_knowledge_search_vector
  ON ai_knowledge_documents USING GIN (search_vector);

CREATE OR REPLACE FUNCTION refresh_ai_knowledge_search_vector()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.content, '')), 'B');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ai_knowledge_search_vector_update ON ai_knowledge_documents;
CREATE TRIGGER ai_knowledge_search_vector_update
BEFORE INSERT OR UPDATE OF title,content ON ai_knowledge_documents
FOR EACH ROW EXECUTE FUNCTION refresh_ai_knowledge_search_vector();
