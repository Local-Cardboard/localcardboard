// Side-effect import: create the shared engine, which installs the virtual
// clock. src/instrumentation-client.ts imports this after agentation and before
// the app (see there).
import { getSharedEngine } from "./engine";

getSharedEngine();
