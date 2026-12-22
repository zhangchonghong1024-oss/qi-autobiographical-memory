import { episodeStamp, recallEpisode } from './memory-autobiography.js';

// One authenticated host request. No profile, query or credential on the
// command line. The outer process owns the hard timeout and checks the
// final version again. Translate the short CPU allowance to this clock.
if (process.send && process.connected) {
  process.once('message', workerData => {
    let response = null;
    try {
      workerData.deadline = performance.now() + Math.min(11200, workerData.expires - Date.now());
      const stamp = episodeStamp(workerData.memoryDir, workerData.query);
      const answer = recallEpisode(workerData, stamp, workerData.deadline);
      response = { stamp, answer };
    } catch { /* fail closed */ }
    if (process.connected) {
      process.send(response, error => {
        if (error) process.exitCode = 1;
        if (process.connected) process.disconnect();
      });
    }
  });
}
