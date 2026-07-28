export const RECALL_STAGES = Object.freeze([
  'observed',
  'captured',
  'eligible',
  'executed',
  'exact',
  'minimized',
  'fixed',
  'guarded',
]);

function validCount(value, stage) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${stage} must be a non-negative safe integer`);
  }
  return value;
}

export function buildRecallFunnel(counts) {
  const stages = RECALL_STAGES.map((stage, index) => {
    const count = validCount(counts[stage], stage);
    const previous = index === 0
      ? null
      : validCount(counts[RECALL_STAGES[index - 1]], RECALL_STAGES[index - 1]);
    if (previous !== null && count > previous) {
      throw new Error(`${stage} cannot exceed ${RECALL_STAGES[index - 1]}`);
    }
    const dropped = previous === null ? 0 : previous - count;
    return {
      stage,
      count,
      fromPrevious: previous === null || previous === 0 ? null : count / previous,
      dropped,
    };
  });
  const priorities = stages
    .filter((stage) => stage.dropped > 0)
    .map((stage, order) => ({
      stage: stage.stage,
      dropped: stage.dropped,
      reason: `recall_drop_${stage.stage}`,
      order,
    }))
    .sort((left, right) => right.dropped - left.dropped || left.order - right.order)
    .map(({ order: _order, ...priority }) => priority);
  return {
    stages,
    largestDropoff: priorities[0] ?? null,
    priorities,
  };
}

function evidenceViolations(target) {
  return (target.phases ?? []).reduce(
    (total, phase) => total + (phase.evidence?.counts?.VIOLATION ?? 0),
    0,
  );
}

export function recallFunnelFromTargets(targets) {
  const promotions = targets.flatMap((target) => target.promotions ?? []);
  const observed = Math.max(
    promotions.length,
    targets.reduce((total, target) => total + evidenceViolations(target), 0),
  );
  const captured = promotions.length;
  const eligible = promotions.filter((promotion) => promotion.gates?.violation);
  const executed = eligible.filter(
    (promotion) => promotion.gates?.deterministicAffectedReplay
      && promotion.gates?.affectedExecutionReached,
  );
  const exact = executed.filter((promotion) => promotion.gates?.exactAffectedIdentity);
  const minimized = exact.filter((promotion) => promotion.gates?.minimized);
  const fixed = minimized.filter(
    (promotion) => promotion.gates?.deterministicFixedNegativeControl
      && promotion.gates?.fixedExecutionReached,
  );
  const guarded = fixed.filter((promotion) => promotion.status === 'promotion_ready');
  return buildRecallFunnel({
    observed,
    captured,
    eligible: eligible.length,
    executed: executed.length,
    exact: exact.length,
    minimized: minimized.length,
    fixed: fixed.length,
    guarded: guarded.length,
  });
}
