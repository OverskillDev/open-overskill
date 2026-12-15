import { redirect } from "next/navigation";
import { Showcase } from "@/components/Showcase";
import { findExample } from "@/lib/showcase";
import { getCustomerStore } from "@/lib/customer-store";
import { customerMode } from "@/lib/customer-configuration";

export const dynamic = "force-dynamic";
export const metadata = {
  title: {absolute:"Open Overskill · The open-source AI app builder starter"},
  description: "Try one quiz with two sample clients. Save a working copy or run the free starter. Live AI requires approval and paid credits.",
};

export default async function Page({searchParams}: {searchParams: Promise<{example?: string | string[]}>}) {
  const hosted = process.env.OPEN_OVERSKILL_HOSTED === "1";
  if (hosted && getCustomerStore().operatorSettings().settings) redirect("/workspace");
  const example = findExample((await searchParams).example);
  return <Showcase installed local={!hosted && customerMode() === "demo"} initial={example?.id} />;
}
