import { HomeComposer } from '@/components/home/home-composer';
import { LandingPage } from '@/components/landing/landing-page';
import { Workspace } from '@/components/shell/workspace';
import { getServerSession } from '@/lib/auth';

export default async function HomePage() {
  const session = await getServerSession();
  if (!session) {
    return <LandingPage />;
  }

  const { user } = session;
  return (
    <Workspace user={user}>
      <HomeComposer user={{ id: user.id, name: user.name }} />
    </Workspace>
  );
}
