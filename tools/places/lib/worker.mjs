// Створено: 2026-12-31
// A process of the build: takes one country at a time from its parent (build.mjs).
import { buildCountry } from './country.mjs';

process.on('message', async (job) => {
  const start = Date.now();
  try {
    const built = await buildCountry(job);
    process.send({ cc: job.cc, ...built, seconds: (Date.now() - start) / 1000 });
  } catch (error) {
    process.send({ cc: job.cc, error: error.stack });
  }
});
