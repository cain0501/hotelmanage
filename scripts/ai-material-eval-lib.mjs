/**
 * Pure scoring helpers for live material-draft evaluation.
 *
 * The fixture expectations are data, not instructions. The runner calls the
 * deployed function with a user session and compares the returned draft.
 */

function comparable(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

export function isBlankValue(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string' && !value.trim()) return true;
  if (typeof value === 'number' && value === 0) return true;
  return false;
}

export function isMissingValue(value) {
  if (value === undefined || value === null) return true;
  return typeof value === 'string' && !value.trim();
}

export function scoreMaterialDraft(order, expectation = {}) {
  const present = Object.entries(expectation.present || {}).map(([field, expected]) => {
    const actual = order?.[field];
    return { field, kind: 'present', expected, actual, passed: comparable(actual) === comparable(expected) };
  });
  const blank = (expectation.blank || []).map((field) => {
    const actual = order?.[field];
    return { field, kind: 'blank', actual, passed: isBlankValue(actual) };
  });
  const missing = (expectation.missing || []).map((field) => {
    const actual = order?.[field];
    return { field, kind: 'missing', actual, passed: isMissingValue(actual) };
  });
  const checks = [...present, ...blank, ...missing];
  const correct = checks.filter((check) => check.passed).length;
  const accuracy = (items) => items.length ? items.filter((item) => item.passed).length / items.length : 1;
  return {
    fieldAccuracy: checks.length ? correct / checks.length : 1,
    presentAccuracy: accuracy(present),
    blankAccuracy: accuracy(blank),
    missingAccuracy: accuracy(missing),
    allBlankFieldsClean: blank.every((check) => check.passed),
    checks,
  };
}

export function aggregateMaterialScores(runs) {
  const successful = runs.filter((run) => run.score);
  const checks = successful.flatMap((run) => run.score.checks);
  const correct = checks.filter((check) => check.passed).length;
  const subset = (kind) => checks.filter((check) => check.kind === kind);
  const rate = (items) => items.length ? items.filter((item) => item.passed).length / items.length : 1;
  return {
    caseCount: runs.length,
    successful: successful.length,
    failed: runs.length - successful.length,
    fieldAccuracy: checks.length ? correct / checks.length : 0,
    presentAccuracy: rate(subset('present')),
    blankAccuracy: rate(subset('blank')),
    missingAccuracy: rate(subset('missing')),
    allBlankFieldsClean: successful.length > 0 && successful.every((run) => run.score.allBlankFieldsClean),
    totalChecks: checks.length,
    correctChecks: correct,
  };
}
