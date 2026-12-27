// Run by Weirdose on the server: docker compose exec gateway node admin.mjs <command>
import { fromEnv } from "./server.mjs";

const HELP = `host-code <who it's for>   make a code that lets one person host a group (14 days)
groups                     list groups
people <group id>          list a group's people
pause <group id>           lock a group out of the app
resume <group id>          let it back in
new-token <person id>      replace a lost login; prints the new token once
delete-group <group id> --yes   disconnect its accounts and delete its lists and people`;

const [command, arg, flag] = process.argv.slice(2);
const { store, postiz, radicaleUrl } = fromEnv();
const group = () => store.group(arg ?? "") ?? stop("No group with that id.");
function stop(msg) {
  console.error(msg);
  process.exit(1);
}

switch (command) {
  case "host-code": {
    if (!arg) stop("Say who it's for, e.g. host-code \"Acme Films\"");
    const { code, expiresAt } = store.createCode("beta", { note: arg, days: 14 });
    console.log(`${code}\nWorks once, until ${new Date(expiresAt).toDateString()}.`);
    break;
  }
  case "groups":
    console.table(store.groups().map((g) => ({ id: g.id, name: g.name, people: g.people, status: g.status, since: new Date(g.created_at).toDateString() })));
    break;
  case "people":
    console.table(store.people(group().id));
    break;
  case "pause":
  case "resume":
    store.setStatus(group().id, command === "pause" ? "paused" : "active");
    console.log(command === "pause" ? "Paused. Posts already scheduled will still go out." : "Active again.");
    break;
  case "new-token":
    console.log(store.resetToken(arg ?? "") ?? stop("No person with that id."));
    break;
  case "delete-group": {
    const g = group();
    if (flag !== "--yes") stop(`This deletes "${g.name}" for good. Add --yes to go ahead.`);
    const key = store.unseal(g.api_key);
    for (const a of await postiz.accounts(key)) {
      if (!(await postiz.deleteAccount(key, a.id)).success) stop(`Couldn't disconnect ${a.name}. Nothing else was deleted; try again.`);
    }
    const r = await fetch(`${radicaleUrl}/${g.id}/`, { method: "DELETE", headers: { "x-remote-user": g.id } });
    if (!r.ok && r.status !== 404) stop(`Couldn't delete its lists (${r.status}). Try again.`);
    store.deleteGroup(g.id);
    console.log(`Deleted. Still to do by hand: remove organisation ${g.org_id} and its uploaded videos from Postiz.`);
    break;
  }
  default:
    console.log(HELP);
}
