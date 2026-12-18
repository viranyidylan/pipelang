const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The API server can be briefly unreachable (still starting, or restarting after a code change).
// The dev proxy then fails without our JSON error body. GETs retry for ~10s; real errors don't.
async function req(method, url, body) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (method === 'GET' && attempt < 20) { await sleep(500); continue; }
      throw new Error('Cannot reach the Pipelang server. Is npm run dev running?');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (res.ok && data) return data;
    if (!data && res.status >= 500 && method === 'GET' && attempt < 20) { await sleep(500); continue; }
    if (!data && res.status >= 500) throw new Error('Cannot reach the Pipelang server. Is npm run dev running?');
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
}

// Sends the raw file as the request body (streamed to disk on the server).
async function upload(url, file, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name), ...headers },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data;
}

export const api = {
  languages: () => req('GET', '/api/languages'),
  listTexts: (lang) => req('GET', `/api/texts?lang=${lang}`),
  getText: (id) => req('GET', `/api/texts/${id}`),
  createText: (lang, title, body) => req('POST', '/api/texts', { lang, title, body }),
  deleteText: (id) => req('DELETE', `/api/texts/${id}`),
  translation: (sentenceId) => req('POST', `/api/sentences/${sentenceId}/translation`),
  words: (sentenceId) => req('POST', `/api/sentences/${sentenceId}/words`),
  wordsBatch: (sentenceIds) => req('POST', '/api/words-batch', { ids: sentenceIds }),
  chunkNotes: (textId, size, k) => req('POST', `/api/texts/${textId}/chunks/${size}/${k}/notes`),
  createFromMedia: (lang, title, file) => upload('/api/texts/from-media', file, { 'X-Lang': lang, 'X-Title': encodeURIComponent(title) }),
  uploadMedia: (textId, file) => upload(`/api/texts/${textId}/media`, file),
  realign: (textId) => req('POST', `/api/texts/${textId}/media/align`),
  // mark: 'known' | 'familiar' | 'ignored', or null to clear it.
  setMark: (lang, lemma, mark) => req(mark ? 'PUT' : 'DELETE', `/api/marks/${lang}/${encodeURIComponent(lemma)}${mark ? `/${mark}` : ''}`),
  setSeen: (lang, word, seen) => req(seen ? 'PUT' : 'DELETE', `/api/seen/${lang}/${encodeURIComponent(word)}`),
  audioAll: (textId) => req('POST', `/api/texts/${textId}/audio`),
  audio: (sentenceId) => req('POST', `/api/sentences/${sentenceId}/audio`),
  // YouTube import and collections
  importYoutube: (lang, url) => req('POST', '/api/import/youtube', { lang, url }),
  importStatus: (importId) => req('GET', `/api/imports/${importId}`),
  prepare: (textId) => req('POST', `/api/texts/${textId}/prepare`),
  done: (textId) => req('PUT', `/api/texts/${textId}/done`),
  collection: (id) => req('GET', `/api/collections/${id}`),
  createCollection: (lang, title) => req('POST', '/api/collections', { lang, title }),
  deleteCollection: (id) => req('DELETE', `/api/collections/${id}`),
  orderCollection: (id, ids) => req('POST', `/api/collections/${id}/order`, { ids }),
  moveText: (textId, collectionId) => req('PATCH', `/api/texts/${textId}`, { collectionId }),
};
