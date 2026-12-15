import { Admin } from "./Admin";
import { findExample } from "@/lib/showcase";
import { customerMode } from "@/lib/customer-configuration";

export const dynamic = "force-dynamic";
export const metadata = { title: "Builder administration", robots: { index: false, follow: false } };
export default async function AdminPage({searchParams}: {searchParams: Promise<{example?: string | string[]; walkthrough?: string | string[]}>}) {
  const params = customerMode() === "demo" ? await searchParams : undefined;
  const example = findExample(params?.example);
  return <Admin hosted={process.env.OPEN_OVERSKILL_HOSTED === "1"} exampleId={example?.id}
    quizGuide={example?.id === "agency" && params?.walkthrough === "quiz"} />;
}
