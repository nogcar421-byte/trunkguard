// Two tiny endpoints trunkguard needs from your app (Express shown; any framework works).
//
//   healthUrl → 2xx when the app is really ready (DB connected, config loaded…)
//   busyUrl   → {"busy": true, "why": "..."} while a restart would hurt (a job, an upload, a long request)
//
// Neither endpoint is mandatory: without healthUrl, "still running after stableSec" counts as healthy;
// without busyUrl, deploys happen as soon as a new release commit appears.

let activeJobs = 0; // increment/decrement around work that must not be cut off

app.get('/health', async (req, res) => {
  try {
    await db.ping();
    res.status(200).send('ok');
  } catch (e) {
    res.status(500).send(`db: ${e.message}`);
  }
});

app.get('/busy', (req, res) => {
  res.json({ busy: activeJobs > 0, why: activeJobs ? `${activeJobs} job(s) running` : '' });
});
