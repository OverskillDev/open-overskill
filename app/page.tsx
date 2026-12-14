import { redirect } from "next/navigation";
import { Showcase } from "@/components/Showcase";
import { findExample } from "@/lib/showcase";
import { getCustomerStore } from "@/lib/customer-store";
import { customerMode } from "@/lib/customer-configuration";

export const dynamic = "force-dynamic";
export const metadata = {
  title: {absolute:"Open Overskill · The open-source AI app builder starter"},
  description: "Try three branded builders. Fork the MIT interface, admin console and adapter. Overskill manages live generation.",
};

export default async function Page({searchParams}: {searchParams: Promise<{example?: string | string[]}>}) {
  const hosted = process.env.OPEN_OVERSKILL_HOSTED === "1";
  if (hosted && getCustomerStore().operatorSettings().settings) redirect("/workspace");
  const example = findExample((await searchParams).example);
  return <Showcase local={!hosted && customerMode() === "demo"} initial={example?.id} />;
}
