// Runs every minute (cron "* * * * *") as its own small Worker, daily-dose-nudge.
// Asks the phone site to send any changes that waited for the computer to come back on.
// It holds no passwords: the site already has them.
export default {
  async scheduled() {
    const res = await fetch("https://view.weirdose.com/feed/apply", { method: "POST", redirect: "manual" });
    if (res.status !== 204) console.error(`The phone site answered ${res.status}`);
  },
};
