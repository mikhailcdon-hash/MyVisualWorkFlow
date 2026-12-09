// A small starter scene so the app doesn't open on an empty void.
import { useApp } from '../core/store';
import * as Ops from '../core/ops';

export function seedWelcomeScene() {
  const s = useApp.getState();
  if (Object.keys(s.doc.objects).length) return;
  if (new URLSearchParams(location.search).has('empty')) return;
  s.runOp(Ops.addPrimitive, { kind: 'roundedBox', at: [0, 0, 0], params: { w: 30, d: 30, h: 30, r: 4, seg: 4 } });
  const doc = useApp.getState().doc;
  // reset history so the starter scene isn't an undo step
  useApp.setState({ history: [{ doc, label: 'New project' }], hIndex: 0, dirty: false, lastOp: null });
}
