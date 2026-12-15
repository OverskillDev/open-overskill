// These fictional examples are public. A URL can select an example, never a
// workspace, credential, custom prompt or saved operator configuration.
export const quizAdmin = "/admin?example=agency&walkthrough=quiz";
export const examples = [
  {
    id: "academy", audience: "Course creators", name: "Crumb Studio", mark: "CS",
    assistant: "Olive", color: "peach", welcome: "What would you like to bake together?",
    instructions: "Build for a baking community. Show the next lesson, a clear progress indicator and a weekly live session. Use accessible contrast and sample data.",
    title: "The Bread Club", editTitle: "Weekly bake tracker",
    prompt: "Build a baking school member portal with Sourdough 101, The Bread Club and a Thursday bake-along.",
    edit: "Add a weekly bake tracker.",
    description: "Give every teacher a builder for their own member portal. Students can follow a lesson and track their next bake.",
  },
  {
    id: "agency", audience: "Agencies", name: "Forma Studio", mark: "FS",
    assistant: "Indigo", color: "iris", welcome: "What will you create for your clients?",
    instructions: "Design a calm client portal with a prominent artwork preview, review states and clearly labeled next steps. Use fictional clients.",
    title: "Brand launch", editTitle: "Delivery checklist",
    prompt: "Build a client portal for a brand launch with artwork and client approvals.",
    edit: "Add a delivery checklist.",
    description: "Give account managers a starting point for every client. Put the creative work, sign-off and final handoff in one place.",
  },
  {
    id: "coaching", audience: "Coaches", name: "Rally Studio", mark: "RS",
    assistant: "Sky", color: "sky", welcome: "What do your coaching clients need?",
    instructions: "Make scheduling easy to use on a phone. Include a clear time zone, selectable times and a single next action. Use example availability.",
    title: "Coaching calendar", editTitle: "Session prep checklist",
    prompt: "Build a coaching scheduler for one-on-one sessions with a choice of time slots.",
    edit: "Add a session prep checklist.",
    description: "Let coaches design their own booking experience. Clients can pick a time and see what to prepare for the session.",
  },
] as const;

export type Example = typeof examples[number];
export const findExample = (id: unknown) => examples.find(item => item.id === id);
export const sourceUrl = "https://github.com/OverskillDev/open-overskill";
