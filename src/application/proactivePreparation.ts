import { Temporal } from "temporal-polyfill";
import type { SuggestionPrompt, SuggestionPromptDetail } from "../contracts/entities.js";
import type { MobileProposalStep } from "../contracts/mobile.js";

const REVISION_FEEDBACK_HEADING = "本版修改要求";

export function proposalPreparationSteps(prompt?: SuggestionPrompt): readonly MobileProposalStep[] | undefined {
  return prompt?.action_steps.map((text, index) => ({
    text,
    state: prompt.preparation_step_states?.[index] ?? "pending",
  }));
}

export function proactiveRevisionFeedback(proposal: SuggestionPromptDetail): readonly string[] {
  if (proposal.revision_feedback !== undefined) return proposal.revision_feedback;
  // Earlier revisions appended the user's last feedback to the preparation prompt.
  const legacyMarker = `\n\n${REVISION_FEEDBACK_HEADING}\n`;
  const markerAt = proposal.prompt.indexOf(legacyMarker);
  return markerAt < 0 ? [] : [proposal.prompt.slice(markerAt + legacyMarker.length)];
}

export function calendarProposalTime(event: NonNullable<SuggestionPromptDetail["calendar_event"]>): string {
  const { start, end } = event;
  if (event.all_day) {
    // iCalendar's exclusive end date is the first day outside the event.
    const lastDay = Temporal.PlainDate.from(end).subtract({ days: 1 }).toString();
    return lastDay > start ? `${start} 至 ${lastDay} · 全天` : `${start} · 全天`;
  }
  const startClock = start.slice(0, 16).replace("T", " ");
  const endClock = start.slice(0, 10) === end.slice(0, 10)
    ? end.slice(11, 16)
    : end.slice(0, 16).replace("T", " ");
  const startOffset = start.slice(19);
  const endOffset = end.slice(19);
  const zone = (offset: string) => offset === "Z" ? "UTC" : `UTC${offset}`;
  return startOffset === endOffset
    ? `${startClock} 至 ${endClock}（${zone(startOffset)}）`
    : `${startClock}（${zone(startOffset)}）至 ${endClock}（${zone(endOffset)}）`;
}

export function proactivePreparationText(proposal: SuggestionPromptDetail): string {
  const event = proposal.calendar_event;
  const feedback = proposal.revision_feedback ?? [];
  return [
    proposal.prompt,
    ...(feedback.length === 1 ? ["", REVISION_FEEDBACK_HEADING, ...feedback] :
      feedback.length > 1 ? [
        "",
        "历次修改要求（按提出顺序，冲突时以较新的意见为准）：",
        ...feedback.map((entry, index) => `${index + 1}. ${entry}`),
      ] : []),
    "",
    `事项：${proposal.title}`,
    `概览：${proposal.overview}`,
    ...(event === undefined ? [] : [`来源日程：${event.title}，${calendarProposalTime(event)}`]),
    "",
    "先前调研记录，按需核对：",
    ...proposal.facts.map((fact) => `- ${fact}`),
    "",
    "准备步骤：",
    ...proposal.action_steps.map((step, index) => `${index + 1}. ${step}`),
    "",
    "本次只调研和准备。发送、提交等外部操作仍需用户在最终预览中确认。",
  ].join("\n");
}
