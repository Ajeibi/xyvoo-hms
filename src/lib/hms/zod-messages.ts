import { z } from "zod";

/*
 * Plain wording for the checks zod does by itself, so nobody at the desk reads "Too small: expected number to be >=0".
 * A message written on the schema still wins. Imported for its side effect by the code that answers form requests.
 */

type Issue = { code?: string; origin?: unknown; expected?: unknown; minimum?: unknown; maximum?: unknown; inclusive?: unknown };

export function plainIssueMessage(issue: Issue): string | undefined {
  if (issue.code === "too_small" && issue.origin === "number") {
    if (Number(issue.minimum) === 0) return issue.inclusive ? "The amount can't be negative." : "Enter an amount above zero.";
    return issue.inclusive ? `Enter ${issue.minimum} or more.` : `Enter more than ${issue.minimum}.`;
  }
  if (issue.code === "too_big" && issue.origin === "number") return issue.inclusive ? `Enter ${issue.maximum} or less.` : `Enter less than ${issue.maximum}.`;
  if (issue.code === "too_small" && issue.origin === "string") return Number(issue.minimum) === 1 ? "Fill in the empty box first." : `Enter at least ${issue.minimum} characters.`;
  if (issue.code === "too_big" && issue.origin === "string") return `Keep it to ${issue.maximum} characters or fewer.`;
  if (issue.code === "invalid_type" && issue.expected === "number") return "Enter a number.";
  return undefined;
}

z.config({ customError: (issue) => plainIssueMessage(issue as Issue) });
