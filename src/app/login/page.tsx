import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth';
import { getDb, schema } from '@/lib/db';
import { LoginForm } from '@/components/LoginForm';
import { supportInfo } from '@/lib/support';
import { featureOn } from '@/lib/features';

export const dynamic = 'force-dynamic';

const nextOf = (v: unknown) => (typeof v === 'string' && /^\/addins\/excel\/[A-Za-z0-9._-]+$/.test(v) ? v : null);

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const next = nextOf((await searchParams).next);
  if (await currentUser()) redirect(next ?? '/');
  const any = getDb().select({ id: schema.users.id }).from(schema.users).limit(1).all().length > 0;
  return <LoginForm signupOpen={!any || featureOn('signup')} firstUser={!any} support={supportInfo()} next={next} />;
}
