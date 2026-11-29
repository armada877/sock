import { parseArgs } from "node:util";
import { isTaskId, tasks } from "./eval-tasks.ts";

const { values } = parseArgs({
  options: {
    task: { type: "string" },
    sandbox: { type: "string" },
    instance: { type: "string", multiple: true, default: [] },
  },
});

if (values.task === undefined || !isTaskId(values.task) || values.sandbox === undefined) {
  console.error("Usage: eval-prompt.ts --task <T1..T5|O1..O3> --sandbox <dir> --instance <name>=<id> ...");
  process.exit(2);
}

const instances = Object.fromEntries(values.instance.map((pair) => pair.split("=") as [string, string]));
console.log(tasks[values.task].orchestratorPrompt(values.sandbox, instances));
