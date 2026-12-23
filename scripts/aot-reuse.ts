// Compare the actual reuse identity function without starting an executor.
import { producerSemantics } from "../src/exp/reuse-runtime.ts";
const result = producerSemantics();
console.log("reason" in result ? result.reason : result.semantics);
