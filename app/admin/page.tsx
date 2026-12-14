import { Admin } from "./Admin";
import { findExample } from "@/lib/showcase";
import { customerMode } from "@/lib/customer-configuration";

export const metadata = { title: "Builder administration", robots: { index: false, follow: false } };
export default async function AdminPage({searchParams}: {searchParams: Promise<{example?: string | string[]}>}) {
  const example = customerMode() === "demo" ? findExample((await searchParams).example) : undefined;
  return <Admin exampleId={example?.id} />;
}
