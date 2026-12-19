// slide.html + scripts/export-slides.mjs: which version of a poster an exported PNG shows (#63).
// renderHash(entry, brand) = SHA-256 of the poster's manifest entry and the brand bar as canonical JSON (keys sorted,
// keys starting with "_" left out at every level, no spaces). pipeline/validate.py slide_render_hash computes the same
// value, so the page, the exporter and the deploy checks agree on whether a PNG still matches the poster it was
// rendered from. No DOM here: Node imports this file too.

/** Canonical JSON: sorted keys, "_"-keys dropped, no whitespace (same bytes as Python json.dumps(sort_keys=True,
 *  separators=(",", ":"), ensure_ascii=False) for strings, integers, booleans, null, lists and objects). */
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => !k.startsWith('_')).sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export async function sha256Hex(text) {
  const c = globalThis.crypto;
  if (!c?.subtle) return '';
  const buf = await c.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The version of one poster: its entry plus the brand bar every poster carries. '' when hashing is unavailable. */
export const renderHash = (entry, brand) => sha256Hex(canon({ brand: brand ?? null, slide: entry ?? null }));

/** slides.json + the auto folder's image posters (auto/index.json), as the page shows them: manifest ids win. */
export function mergeAuto(data, autoDoc) {
  const own = Array.isArray(data?.slides) ? data.slides : [];
  const auto = Array.isArray(autoDoc?.slides) ? autoDoc.slides.filter((x) => x && x.auto === true && x.template === 'image') : [];
  const ids = new Set(own.map((x) => x?.id));
  return { ...data, slides: [...own, ...auto.filter((x) => !ids.has(x.id))] };
}
