import { HomeComposer } from '@/components/home/home-composer';
import { LandingPage } from '@/components/landing/landing-page';
import { Workspace } from '@/components/shell/workspace';
import { getServerSession } from '@/lib/auth';

export default async function Home() {
  const session = await getServerSession();
  if (session) {
    return (
      <Workspace user={session.user}>
        <HomeComposer user={{ id: session.user.id, name: session.user.name }} />
      </Workspace>
    );
  }

  return <LandingPage />;
}
