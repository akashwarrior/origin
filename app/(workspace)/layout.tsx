import { requireServerUser } from "@/lib/auth";
import { Workspace } from "@/components/shell/workspace";

export default async function WorkspaceLayout({ children }: LayoutProps<"/">) {
  return <Workspace user={await requireServerUser()}>{children}</Workspace>;
}
