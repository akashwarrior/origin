import { Workspace } from '@/components/shell/workspace';
import { requireServerUser } from '@/lib/auth';

export default async function WorkspaceLayout({ children }: LayoutProps<'/'>) {
  const user = await requireServerUser();
  return <Workspace user={user}>{children}</Workspace>;
}
