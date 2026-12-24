import type {
  ContextPack,
  PackBudgetSection,
  PackBudgetStopReason,
} from '@kmind/shared';

/** Default disclosure budget per progressive disclosure tier. */
export const DEFAULT_PACK_MAX_CHARS: Record<
  'brief' | 'standard' | 'full',
  number
> = {
  brief: 4000,
  standard: 12000,
  full: 48000,
};

export const PACK_BUDGET_MIN_CHARS = 200;
export const PACK_BUDGET_MAX_CHARS = 200_000;

/**
 * Serialized pack size used for budget accounting.
 * Excludes `budget` and `trace` telemetry so diagnostics do not crowd out
 * knowledge disclosure.
 */
export function packSerializedChars(pack: ContextPack): number {
  const { budget: _budget, trace: _trace, ...rest } = pack;
  return JSON.stringify(rest).length;
}

/**
 * Resolve effective maxChars: positive finite numbers are clamped to
 * [PACK_BUDGET_MIN_CHARS, PACK_BUDGET_MAX_CHARS]; invalid/missing falls back
 * to the detail-tier default.
 */
export function resolvePackMaxChars(
  maxChars?: number,
  detail?: 'brief' | 'standard' | 'full',
): number {
  const tier = detail === 'brief' || detail === 'full' ? detail : 'standard';
  if (typeof maxChars === 'number' && Number.isFinite(maxChars) && maxChars > 0) {
    return Math.min(
      PACK_BUDGET_MAX_CHARS,
      Math.max(PACK_BUDGET_MIN_CHARS, Math.floor(maxChars)),
    );
  }
  return DEFAULT_PACK_MAX_CHARS[tier];
}

/**
 * Enforce a disclosure char budget on a ContextPack (deterministic, read-only
 * on the vault). Trims lower-priority sections in a fixed order and attaches
 * the `budget` telemetry field:
 *   anchorImpact -> neighborhood -> related -> facets -> alternatives -> focus.bodyExcerpt -> problemStatus
 * Focus is never dropped. Focus summary/scenario/boundary stay intact.
 * Idempotent: already-dropped content is not restored.
 */
export function enforcePackBudget(
  pack: ContextPack,
  opts: { maxChars?: number; detail?: 'brief' | 'standard' | 'full' },
): ContextPack {
  const maxChars = resolvePackMaxChars(opts.maxChars, opts.detail);
  const state: ContextPack = structuredClone(pack);
  delete state.budget;

  const sections: PackBudgetSection[] = [
    ...(pack.budget?.truncatedSections ?? []),
  ];
  const mark = (section: PackBudgetSection): void => {
    if (!sections.includes(section)) sections.push(section);
  };

  const wasTruncated =
    pack.budget?.truncated === true || sections.length > 0;
  const wasFocusOver = pack.budget?.stopReason === 'focus_over_budget';

  const chars = (): number => packSerializedChars(state);
  const fits = (): boolean => chars() <= maxChars;

  if (fits() && !wasTruncated) {
    return withBudget(state, {
      maxChars,
      usedChars: chars(),
      truncated: false,
      truncatedSections: [],
      stopReason: 'within_budget',
    });
  }

  const trimAnchorImpact = (): void => {
    if (state.anchorImpact.length === 0) return;
    mark('anchorImpact');
    for (let i = state.anchorImpact.length - 1; i >= 0 && !fits(); i--) {
      const impact = state.anchorImpact[i]!;
      while (
        !fits() &&
        (impact.callers.length > 0 || impact.coCiting.length > 0)
      ) {
        if (impact.callers.length >= impact.coCiting.length) {
          impact.callers.pop();
        } else {
          impact.coCiting.pop();
        }
      }
    }
    while (!fits() && state.anchorImpact.length > 0) {
      state.anchorImpact.pop();
    }
  };

  const trimNeighborhood = (): void => {
    const nb = state.neighborhood;
    if (!nb) return;
    mark('neighborhood');
    while (!fits() && nb.links.length > 0) nb.links.pop();
    // Drop highest-hop nodes first (stable sort keeps deterministic order).
    nb.nodes.sort((a, b) => a.hop - b.hop);
    while (!fits() && nb.nodes.length > 0) nb.nodes.pop();
    if (!fits()) {
      state.neighborhood = null;
    } else {
      nb.truncated = true;
    }
  };

  const trimRelated = (): void => {
    if (state.related.length === 0) return;
    mark('related');
    for (let i = state.related.length - 1; i >= 0 && !fits(); i--) {
      const item = state.related[i]!;
      if (item.bodyExcerpt.length > 0) item.bodyExcerpt = '';
    }
    while (!fits() && state.related.length > 0) state.related.pop();
  };

  const trimFacets = (): void => {
    const facets = state.facets;
    if (!facets || facets.length === 0) return;
    mark('facets');
    for (let i = facets.length - 1; i >= 0 && !fits(); i--) {
      for (const item of facets[i]!.items) {
        delete item.matchedSections;
        delete item.summary;
      }
    }
    while (!fits() && facets.length > 0) {
      const last = facets[facets.length - 1]!;
      if (last.items.length > 1) last.items.pop();
      else facets.pop();
    }
    if (facets.length === 0) delete state.facets;
  };

  const trimAlternatives = (): void => {
    if (state.alternatives.length === 0) return;
    mark('alternatives');
    while (!fits() && state.alternatives.length > 0) state.alternatives.pop();
  };

  const trimFocusBody = (): void => {
    const focus = state.focus;
    if (!focus || focus.bodyExcerpt.length === 0) return;
    mark('focus');
    const original = focus.bodyExcerpt;
    let lo = 0;
    let hi = original.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      focus.bodyExcerpt = original.slice(0, mid);
      if (fits()) lo = mid;
      else hi = mid - 1;
    }
    focus.bodyExcerpt = original.slice(0, lo);
  };

  const trimProblemStatus = (): void => {
    if (!state.problemStatus) return;
    mark('problemStatus');
    state.problemStatus = null;
  };

  const trimContent = (): void => {
    if (!fits()) trimAnchorImpact();
    if (!fits()) trimNeighborhood();
    if (!fits()) trimRelated();
    if (!fits()) trimFacets();
    if (!fits()) trimAlternatives();
    if (!fits()) trimFocusBody();
    if (!fits()) trimProblemStatus();
  };

  let reason: PackBudgetStopReason = wasTruncated
    ? wasFocusOver
      ? 'focus_over_budget'
      : 'budget_exhausted'
    : 'within_budget';

  const applyMeta = (): void => {
    for (const section of sections) {
      const h = `budget_truncated:${section}`;
      if (!state.hints.includes(h)) state.hints.push(h);
    }
    const stopHint = `budget_stop:${reason}`;
    const stopIdx = state.hints.findIndex((h) => h.startsWith('budget_stop:'));
    if (stopIdx >= 0) {
      state.hints[stopIdx] = stopHint;
    } else {
      state.hints.push(stopHint);
    }
    const focus = state.focus;
    if (!focus || reason === 'within_budget') return;
    const queries = state.nextQueries ? [...state.nextQueries] : [];
    const add = (q: string): void => {
      if (!queries.includes(q)) queries.push(q);
    };
    add(
      `kmind pack --id ${focus.id} --max-chars ${Math.min(
        PACK_BUDGET_MAX_CHARS,
        maxChars * 2,
      )}`,
    );
    if (
      sections.some(
        (s) => s === 'neighborhood' || s === 'related' || s === 'anchorImpact',
      )
    ) {
      add(`kmind pack --id ${focus.id} --detail full`);
    }
    state.nextQueries = queries;
  };

  if (!fits()) {
    for (let pass = 0; pass < 4; pass++) {
      trimContent();
      const contentOver = !fits();
      if (contentOver) mark('focus');
      reason = contentOver ? 'focus_over_budget' : 'budget_exhausted';
      applyMeta();
      if (fits() || contentOver) break;
    }
    if (!fits()) reason = 'focus_over_budget';
  } else {
    // Already-truncated pack that now fits: keep its history, don't restore.
    reason = wasFocusOver
      ? 'focus_over_budget'
      : sections.length > 0
        ? 'budget_exhausted'
        : 'within_budget';
    if (sections.length > 0) applyMeta();
  }

  const truncated = sections.length > 0 || reason !== 'within_budget';
  if (!truncated) reason = 'within_budget';
  return withBudget(state, {
    maxChars,
    usedChars: chars(),
    truncated,
    truncatedSections: sections,
    stopReason: reason,
  });
}

function withBudget(
  pack: ContextPack,
  budget: NonNullable<ContextPack['budget']>,
): ContextPack {
  return { ...pack, budget };
}
