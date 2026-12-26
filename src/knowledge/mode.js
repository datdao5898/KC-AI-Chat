// RAG_ENGINE: v1 = the keyword search in rag.js; shadow = v1 answers, v2 only writes what it would
// have found to data/rag_shadow.log; v2 = answers are written from src/knowledge.
const MODES = ['v1', 'shadow', 'v2'];

function ragEngine() {
  const mode = String(process.env.RAG_ENGINE || 'v1').trim().toLowerCase();
  return MODES.includes(mode) ? mode : 'v1';
}

module.exports = { ragEngine };
