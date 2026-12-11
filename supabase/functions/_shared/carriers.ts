// National shipping agencies Kenex works with. Single list: the label reader, the dispatch tool and the reply guard use it.
export const CARRIERS = ["MRW", "ZOOM", "TEALCA", "DOMESA"] as const;

/** An agency named anywhere in a text («MRW CASHEA», «Zoom»). */
export const CARRIER_RE = new RegExp(`\\b(${CARRIERS.join("|")})\\b`, "i");
