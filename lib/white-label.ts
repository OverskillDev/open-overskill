// Safe shared presentation types. Never send operator-only fields to a creator.
export const palettes = {
  grass: ["#45e760", "#1e742d"],
  lagoon: ["#5de3ce", "#006d66"],
  iris: ["#bea9ff", "#6140b3"],
  peach: ["#ffb58a", "#a14315"],
  sky: ["#88cdff", "#155e99"],
} as const;
export type Brand = {
  name: string; assistant: string; welcome: string; support: string;
  color: keyof typeof palettes; mark: string;
};
export type Settings = Brand & { instructions: string; appLimit: number; dailyLimit: number };
export type Member = { id: string; name: string; apps: number; builds: number; paused: number; state: string; expiresAt?: string | null; recovery?: "lookup" | "recover" };
export type Dashboard = {
  status: "active" | "approval_required" | "contact_sales"; plan: "ultra" | "enterprise" | "demo" | null;
  teamId?: number; upgradeUrl?: string; revision: number; settings: Settings;
  members: Member[]; total: number; history: { action: string; target: string | null; at: string }[];
};
export function publicBrand({name, assistant, welcome, support, color, mark}: Settings): Brand {
  return {name, assistant, welcome, support, color, mark};
}
