import { sampleButtons, type CampaignContent } from "./white-label";

type Review = {
  counts: number[];
  rates: (number | null)[];
  loss: number;
  focus: number | null;
  advice: string;
  content: CampaignContent | null;
};

const steps = ["Leads", "Booked", "Attended", "Joined"];

// Only the stage selects wording. A draft never receives the counts,
// comparison period, account reference, recipient list or a destination.
function followUp(stage: number): CampaignContent {
  if (stage === 0) return {
    title: "Plan a first visit",
    headline: "Choose a first visit that fits your goals",
    question: "What would help you get started?",
    choices: [
      {label:"A quick tour", result:"Pick a tour time to see the space and meet the team."},
      {label:"A class to try", result:"Choose a first visit and ask about a beginner class."},
      {label:"A chat with a coach", result:"Choose a time to talk through your goals before your first session."},
    ],
    cta: sampleButtons.main.cta,
  };
  if (stage === 1) return {
    title: "Return to your visit",
    headline: "Let’s find a better time for your visit",
    question: "What would make it easier to come in?",
    choices: [
      {label:"I need a different time", result:"Check for a time that works better. Confirm the change with the front desk."},
      {label:"I missed my visit", result:"Choose another day for a fresh start. Bring any questions for the team."},
      {label:"I have a question", result:"Look for a time to talk with the team before you visit."},
    ],
    cta: sampleButtons.main.cta,
  };
  return {
    title: "First week plan",
    headline: "Make your first week at the gym your own",
    question: "How would you like to train?",
    choices: [
      {label:"I prefer a group", result:"Choose a beginner class for your first week and ask about bringing a friend."},
      {label:"I want a coach", result:"Start with a short planning session. Bring one goal to discuss with your coach."},
      {label:"I like to train solo", result:"Ask for an equipment tour and set aside time for two independent visits."},
    ],
    cta: sampleButtons.answers[2].cta,
  };
}

export function reviewMembership(raw: readonly string[]): Review | {error: string; invalid: number[]} {
  const invalid = steps.flatMap((_, i) =>
    typeof raw[i] === "string" && /^\d{1,7}$/.test(raw[i]) ? [] : [i]);
  if (raw.length !== steps.length || invalid.length) {
    return {error:"Enter four whole numbers from 0 to 9,999,999.", invalid};
  }
  const counts = raw.map(Number);
  const losses = counts.slice(1).map((n, i) => counts[i] - n);
  const increasing = losses.flatMap((loss, i) => loss < 0 ? [i + 1] : []);
  if (increasing.length) {
    const step = increasing[0];
    return {error:steps[step]+" can’t exceed "+steps[step-1]+". Count the same people at each step.", invalid:increasing};
  }
  const rates = counts.slice(1).map((n, i) => counts[i] ? 100 * n / counts[i] : null);
  const loss = Math.max(...losses);
  if (!loss) {
    const advice = counts[0] ? "No drop to follow up on. Check that the group includes every lead." :
      "Enter counts for a group that has had the full 30 days.";
    return {counts,rates,loss,focus:null,advice,content:null};
  }
  const focus = losses.indexOf(loss);
  const tied = losses.lastIndexOf(loss) !== focus;
  const advice = (tied ? "Two or more steps tied. Start with the earliest. " : "") + [
    "Try helping new leads choose the kind of visit they want before booking.",
    "Try a reminder that helps people choose another visit time.",
    "Try giving each visitor a first-week plan and an invitation to join.",
  ][focus];
  return {counts,rates,loss,focus,advice,content:followUp(focus)};
}

// A tracker is an alternative handoff for the installed demo. Only fixed
// public wording is eligible. Never serialize the review or a visitor action.
const visitPlans = [
  {file:"first-visit", title:"Plan your first visit", actions:[
    "Choose what you want to see on your tour", "Pick a beginner class to try", "Write down a question for the coach",
  ], next:["Check the route to the gym", "Bring what you need for your first visit"]},
  {file:"return-visit", title:"Plan your return visit", actions:[
    "Check which days work better", "Pick a new day for your visit", "Write down your question for the team",
  ], next:["Confirm the new time with the front desk", "Set a reminder before you leave"]},
  {file:"first-week", title:"Your first week", actions:[
    "Choose a beginner group class", "Bring one goal to your coaching session", "Ask for a tour of the equipment",
  ], next:["Try your first workout", "Plan your next visit"]},
];

// The public demo and Admin must give the same answer the same three steps.
// Return a fresh copy. Counts, clients and checkmarks never enter this helper.
export function visitTracker(stage: number, answer: number) {
  if (!Number.isInteger(stage) || !Number.isInteger(answer)) return null;
  const plan = visitPlans[stage];
  if (!plan?.actions[answer]) return null;
  return {file:plan.file, title:plan.title, steps:[plan.actions[answer], ...plan.next]};
}
