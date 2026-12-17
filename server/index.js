import { app } from './app.js';
import { resumeAlignments } from './media.js';
import { resetDownloads } from './db.js';
import { lemmatizeAll } from './lemmas.js';

// Last line of defence: one failed provider call (e.g. Gemini 503) must never take the server down.
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e));

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`pipelang server on http://localhost:${PORT}`);
  resetDownloads(); // a download cut off by a restart starts over; never resumes a transcription it shouldn't
  resumeAlignments();
  lemmatizeAll(); // texts from before known-word counts (free, local)
});
