// All rules, in the order they run.

import { rulesA } from "./rules-a.mjs";
import { rulesB } from "./rules-b.mjs";
import { rulesC } from "./rules-c.mjs";
import { rulesD } from "./rules-d.mjs";

export const rules = [ ...rulesA, ...rulesB, ...rulesC, ...rulesD ];
