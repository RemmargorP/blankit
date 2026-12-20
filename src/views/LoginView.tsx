import { LogIn } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, Panel } from '../components/ui';
import { useSession } from '../state/session';

const field = 'h-12 w-full rounded-xl bg-white px-3.5 text-[16px] ring-2 ring-frost-200 outline-none focus:ring-frost-400';
const label = 'mb-1.5 block text-[15px] font-semibold';

/** /admin-login takes the admin code. Every other address asks for a username and password. */
export function LoginView({ admin }: { admin: boolean }) {
  const { signIn, signInAdmin } = useSession();
  const nav = useNavigate();
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await (admin ? signInAdmin(secret) : signIn(username, secret));
      // The app sends everyone else on to their own page. The admin page opens from the Demo button only.
      nav('/hub', { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work. Try again.');
      setSecret('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[440px] py-4 sm:py-10">
      <Panel title={admin ? 'Admin sign-in' : 'Sign in to Blankit'}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (secret.trim() && (admin || username.trim())) submit();
          }}
        >
          {!admin && (
            <div>
              <label htmlFor="username" className={label}>
                Username
              </label>
              <input id="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus value={username} onChange={(e) => setUsername(e.target.value)} className={field} />
            </div>
          )}
          <div>
            <label htmlFor="secret" className={label}>
              {admin ? 'Admin code' : 'Password'}
            </label>
            <input id="secret" type="password" autoComplete={admin ? 'off' : 'current-password'} autoFocus={admin} value={secret} onChange={(e) => setSecret(e.target.value)} aria-invalid={!!error} aria-describedby={error ? 'login-error' : undefined} className={field} />
          </div>
          {error && (
            <p id="login-error" role="alert" className="rounded-xl bg-berry-50 p-3.5 text-[14.5px] text-berry-700 ring-1 ring-berry-500/30">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" icon={LogIn} busy={busy} disabled={!secret.trim() || (!admin && !username.trim())}>
            Sign in
          </Button>
        </form>
      </Panel>
      <p className="mt-5 text-center text-[14px]">
        <Link to={admin ? '/' : '/admin-login'} className="font-semibold text-frost-700 underline underline-offset-4 hover:text-frost-800">
          {admin ? 'Back to normal sign-in' : 'Admin sign-in'}
        </Link>
      </p>
    </div>
  );
}
