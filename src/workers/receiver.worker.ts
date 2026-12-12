/// <reference lib="webworker" />
// Hosts the fountain decoder off the main thread (the final elimination step can take a
// moment for multi-megabyte transfers and must not freeze the camera preview).
import { Receiver, type ReceiverStatus } from "../core/transfer";

export type ReceiverIn = { type: "packets"; list: Uint8Array[] } | { type: "reset" };
export type ReceiverOut =
  | { type: "status"; status: ReceiverStatus | null; known: Uint8Array | null; useful: number; switched: boolean }
  | { type: "done"; status: ReceiverStatus; envelope: Uint8Array };

let rx = new Receiver();
let useful = 0;
let switched = false;
let lastPost = 0;
let finished = false;
const post = (m: ReceiverOut, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);

function postStatus(force = false) {
  const now = performance.now();
  if (!force && now - lastPost < 120) return;
  lastPost = now;
  const known = rx.knownMap;
  post({ type: "status", status: rx.status(), known: known ? known.slice() : null, useful, switched });
  switched = false;
}

self.onmessage = (e: MessageEvent<ReceiverIn>) => {
  const m = e.data;
  if (m.type === "reset") {
    rx = new Receiver();
    useful = 0;
    finished = false;
    return;
  }
  if (finished) return;
  for (const pkt of m.list) {
    const r = rx.ingest(pkt);
    if (r === "useful") useful++;
    if (r === "switched") {
      switched = true;
      useful = 1;
    }
    if (rx.done) break;
  }
  if (rx.done) {
    finished = true;
    postStatus(true);
    const env = rx.result()!.slice();
    post({ type: "done", status: rx.status()!, envelope: env }, [env.buffer]);
  } else postStatus();
};
