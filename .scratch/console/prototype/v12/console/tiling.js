// The auto-tiling rule (r2-04) as plain functions over one workspace's layout tree.
// A layout is { root, focus, max, seq }. A node is a leaf { t:"leaf", id, tabs:[paneId], active }
// or a split { t:"split", id, dir:"h"|"v", ratio, a, b } where a is left/top and b is right/bottom.
//
// Open order decides the slot: 1 fills; 2 splits left | right, new on the right; 3 splits the right
// half top | bottom, new bottom-right; 4 splits the left half, new bottom-left. Existing panes keep
// their place and only shrink. A 5th open becomes a tab in the focused slot (the open choice taken).
// Close lets the slot's sibling grow back into the parent. Nothing else moves a pane except the
// person's own header drag, which swaps two slots.
(function () {
  let next = 1;
  const nid = (p) => `${p}${next++}`;

  const leaf = (paneId) => ({ t: "leaf", id: nid("L"), tabs: [paneId], active: 0 });
  const empty = () => ({ root: null, focus: null, max: null, seq: 0 });

  function leaves(node, out = []) {
    if (!node) return out;
    if (node.t === "leaf") out.push(node);
    else { leaves(node.a, out); leaves(node.b, out); }
    return out;
  }
  const findLeaf = (L, id) => leaves(L.root).find((l) => l.id === id) || null;
  const leafOfPane = (L, paneId) => leaves(L.root).find((l) => l.tabs.includes(paneId)) || null;
  const paneIds = (L) => leaves(L.root).flatMap((l) => l.tabs);

  // Returns { leaf, how } where how is "fill" | "split" | "tab".
  function open(L, paneId) {
    if (!L.root) {
      L.root = leaf(paneId);
      L.focus = L.root.id;
      return { leaf: L.root, how: "fill" };
    }
    if (L.root.t === "leaf") {
      const n = leaf(paneId);
      L.root = { t: "split", id: nid("S"), dir: "h", ratio: 0.5, a: L.root, b: n };
      L.focus = n.id;
      return { leaf: n, how: "split" };
    }
    // Root is split: split the second half first, then the first, across the root's direction.
    const cross = L.root.dir === "h" ? "v" : "h";
    for (const side of ["b", "a"]) {
      const child = L.root[side];
      if (child.t === "leaf") {
        const n = leaf(paneId);
        L.root[side] = { t: "split", id: nid("S"), dir: cross, ratio: 0.5, a: child, b: n };
        L.focus = n.id;
        return { leaf: n, how: "split" };
      }
    }
    // Four slots are full: the new pane becomes a tab in the focused slot.
    const f = findLeaf(L, L.focus) || leaves(L.root)[0];
    f.tabs.push(paneId);
    f.active = f.tabs.length - 1;
    L.focus = f.id;
    return { leaf: f, how: "tab" };
  }

  function parentOf(node, target, parent = null) {
    if (!node) return null;
    if (node === target) return parent;
    if (node.t === "split") return parentOf(node.a, target, node) || parentOf(node.b, target, node);
    return null;
  }

  // Close the active tab of a slot. When the slot empties, its sibling grows back into the parent.
  function closeActive(L, leafId) {
    const l = findLeaf(L, leafId);
    if (!l) return null;
    const removed = l.tabs.splice(l.active, 1)[0];
    if (l.tabs.length) {
      l.active = Math.min(l.active, l.tabs.length - 1);
      return removed;
    }
    removeLeaf(L, l);
    return removed;
  }

  function closePane(L, paneId) {
    const l = leafOfPane(L, paneId);
    if (!l) return;
    l.active = l.tabs.indexOf(paneId);
    closeActive(L, l.id);
  }

  function removeLeaf(L, l) {
    if (L.max === l.id) L.max = null;
    const p = parentOf(L.root, l);
    if (!p) { L.root = null; L.focus = null; return; }
    const sib = p.a === l ? p.b : p.a;
    const gp = parentOf(L.root, p);
    if (!gp) L.root = sib;
    else if (gp.a === p) gp.a = sib;
    else gp.b = sib;
    if (L.focus === l.id) L.focus = leaves(sib)[0].id;
  }

  // The person's header drag: the two slots trade their panes; the slots stay where they are.
  function swap(L, fromId, toId) {
    const a = findLeaf(L, fromId), b = findLeaf(L, toId);
    if (!a || !b || a === b) return false;
    [a.tabs, b.tabs] = [b.tabs, a.tabs];
    [a.active, b.active] = [b.active, a.active];
    L.focus = b.id;
    return true;
  }

  window.Tiling = { empty, open, closeActive, closePane, swap, leaves, findLeaf, leafOfPane, paneIds };
})();
