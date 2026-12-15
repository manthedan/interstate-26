// Resolve per vehicle root. Canonicalize LOD/state before looking up siblings.
// buildCoachEntries() uses stock names (including the dedicated accessories).
// buildCoachVariantEntries() adds e.g. wc_variant_wf11bdym, xa_variant_xh11bdym,
// cp_variant_cr11bdym and root-local wheel finishes. For merged bodies resolve
// all four panels under the same variant before applying the base offsets.
export const COACH_TRIGGERS = Object.freeze({
  wc11nose: 'wc',
  wc11bean: 'wc',
  xa11hmp_: 'xa',
  xa11lgta: 'xa',
  xa11lgtb: 'xa',
  xa11lgtc: 'xa',
  xa11lgtd: 'xa',
  cp11sirn: 'cp',
  cp11slht: 'cp',
  cp11gunm: 'cp',
});
export const shared = Object.freeze({ wc: 'wf', xa: 'xh', cp: 'cr' });
// WA wheels share pivots across rim numbers. Preserve WC front (a) / rear (7) colors.
export const wheelTypes = Object.freeze({
  wf: '8',
  wc: 'a7',
  xh: '2',
  xa: '2',
  cr: '2',
  cp: '8',
  js: '2',
  ch: '0',
  fd: '3',
  ds: '3',
});
export function coachVariantKey(root, stem) {
  if (shared[root] && stem.startsWith(shared[root]) && /^..11bdy[fmbt]$/.test(stem))
    return root + '_variant_' + stem;
  if (Object.hasOwn(wheelTypes, root) && /^wa11[lr]wl[0-9a]$/.test(stem)) {
    const type = wheelTypes[root].includes(stem.at(-1)) ? stem.at(-1) : wheelTypes[root][0];
    return root + '_variant_' + stem.slice(0, -1) + type;
  }
  return stem;
}

export const blueCab = Object.freeze(['mx11bdyf', 'mx11bdym', 'mx11bdyt']);
export const COMMERCIAL_TRIGGERS = Object.freeze({ mt11bdyb: 'mt' });
export const SHARED_VARIANT_TRIGGERS = Object.freeze({ ...COACH_TRIGGERS, ...COMMERCIAL_TRIGGERS });

export function resolveVehicleVariantStem(tag, stem) {
  return tag === 'mt' && blueCab.includes(stem) ? 'mt_' + stem : coachVariantKey(tag, stem);
}

// Discover the whole vehicle before drawing any panel. Registry order can
// put the identifying accessory after every panel and wheel.
export function vehicleVariants(entities) {
  const tags = new Map();
  for (const { vehicleRootId, rootId, asset } of entities) {
    const id = vehicleRootId || rootId;
    if (id == null) continue;
    const part = /(?:^|[\\/])([a-z]{2})[1-4][1-4]([a-z0-9_]{4})(?:\.geo)?$/i.exec(asset);
    if (!part) continue;
    const family = part[1].toLowerCase(), suffix = part[2].toLowerCase();
    const tag = SHARED_VARIANT_TRIGGERS[family + '11' + suffix];
    if (tag) tags.set(id, tag);
    else if (!tags.has(id) && suffix.startsWith('bdy') && Object.hasOwn(wheelTypes, family))
      tags.set(id, family);
  }
  return tags;
}
