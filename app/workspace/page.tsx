import { Workspace } from "@/components/workspace/Workspace";
import { currentSettings } from "@/lib/operator";
import { publicBrand } from "@/lib/white-label";
export const dynamic = "force-dynamic";
export function generateMetadata() {
  const {name,welcome,logo} = currentSettings();
  return { title:{absolute: `Your workspace — ${name}`}, description:welcome, ...(logo ? {icons:{icon:logo}} : {}), robots:{index:false,follow:false} };
}
export default function WorkspacePage() {
  return <Workspace brand={publicBrand(currentSettings())} hosted={process.env.OPEN_OVERSKILL_HOSTED === "1"} />;
}
