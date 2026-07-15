import { useEffect, useRef } from 'react';
import {
  ClerkProvider,
  SignIn,
  SignUp,
  Show,
  useClerk,
} from '@clerk/react';
import { publishableKeyFromHost } from '@clerk/react/internal';
import { shadcn } from '@clerk/themes';
import {
  Switch,
  Route,
  useLocation,
  Router as WouterRouter,
} from 'wouter';
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { AppShell } from '@/components/app-shell';
import { DashboardPage } from '@/pages/dashboard';
import { SourceVaultPage } from '@/pages/source-vault';
import { ProjectAuditsPage } from '@/pages/project-audits';
import { ProjectDetailPage } from '@/pages/project-detail';
import { CandidateReviewPage } from '@/pages/candidate-review';
import { InventionRegistryPage } from '@/pages/invention-registry';
import { InventionDetailPage } from '@/pages/invention-detail';
import { KnowledgeGraphPage } from '@/pages/knowledge-graph';
import { ReconciliationPage } from '@/pages/reconciliation';
import { AuditLogPage } from '@/pages/audit-log';
import { ExportsPage } from '@/pages/exports';
import { ResearchIntelligencePage } from '@/pages/research-intelligence';
import { PublicationPlannerPage } from '@/pages/publication-planner';
import { RoleManagementPage } from '@/pages/role-management';
import { DrivePermissionsPage } from '@/pages/drive-permissions';
import { FounderReviewPage } from '@/pages/founder-review';
import { InventionFamiliesPage } from '@/pages/invention-families';
import { PortfolioReconciliationPage } from '@/pages/portfolio-reconciliation';
import { RevisionInboxPage } from '@/pages/revision-inbox';
import { JobsPage } from '@/pages/jobs';

const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);

const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || '/'
    : path;
}

if (!clerkPubKey) {
  throw new Error('Missing VITE_CLERK_PUBLISHABLE_KEY in .env file');
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: 'clerk',
  options: {
    logoPlacement: 'inside' as const,
    logoLinkUrl: basePath || '/',
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: '#111827',
    colorForeground: '#111827',
    colorMutedForeground: '#6b7280',
    colorDanger: '#dc2626',
    colorBackground: '#ffffff',
    colorInput: '#f9fafb',
    colorInputForeground: '#111827',
    colorNeutral: '#e5e7eb',
    fontFamily: 'inherit',
    borderRadius: '0.5rem',
  },
  elements: {
    rootBox: 'w-full flex justify-center',
    cardBox: 'bg-white rounded-2xl w-[440px] max-w-full overflow-hidden shadow-lg border border-gray-200',
    card: '!shadow-none !border-0 !bg-transparent !rounded-none',
    footer: '!shadow-none !border-0 !bg-transparent !rounded-none',
    headerTitle: 'text-gray-900 font-semibold',
    headerSubtitle: 'text-gray-500',
    socialButtonsBlockButtonText: 'text-gray-800',
    formFieldLabel: 'text-gray-700',
    footerActionLink: 'text-gray-900 font-medium',
    footerActionText: 'text-gray-500',
    dividerText: 'text-gray-400',
    identityPreviewEditButton: 'text-gray-700',
    formFieldSuccessText: 'text-emerald-600',
    alertText: 'text-red-600',
    logoBox: 'py-2',
    logoImage: 'h-9 w-9',
    socialButtonsBlockButton: 'border-gray-200',
    formButtonPrimary: 'bg-gray-900 hover:bg-gray-800 text-white',
    formFieldInput: 'border-gray-200',
    footerAction: 'py-3',
    dividerLine: 'bg-gray-200',
    alert: 'border-red-200 bg-red-50',
    otpCodeFieldInput: 'border-gray-200',
    formFieldRow: '',
    main: '',
  },
};

function SignInPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-gray-50 px-4">
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
      />
    </div>
  );
}

function SignUpPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-gray-50 px-4">
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
      />
    </div>
  );
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (
        prevUserIdRef.current !== undefined &&
        prevUserIdRef.current !== userId
      ) {
        qc.clear();
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, qc]);

  return null;
}

function AuthenticatedApp() {
  return (
    <AppShell>
      <Switch>
        <Route path="/" component={DashboardPage} />
        <Route path="/sources" component={SourceVaultPage} />
        <Route path="/projects" component={ProjectAuditsPage} />
        <Route path="/jobs" component={JobsPage} />
        <Route path="/projects/:id" component={ProjectDetailPage} />
        <Route path="/candidates" component={CandidateReviewPage} />
        <Route path="/inventions" component={InventionRegistryPage} />
        <Route path="/inventions/:id" component={InventionDetailPage} />
        <Route path="/knowledge-graph" component={KnowledgeGraphPage} />
        <Route path="/research-intelligence" component={ResearchIntelligencePage} />
        <Route path="/publication-planner" component={PublicationPlannerPage} />
        <Route path="/revision-inbox" component={RevisionInboxPage} />
        <Route path="/reconciliation" component={ReconciliationPage} />
        <Route path="/audit-log" component={AuditLogPage} />
        <Route path="/exports" component={ExportsPage} />
        <Route path="/roles" component={RoleManagementPage} />
        <Route path="/drive-permissions" component={DrivePermissionsPage} />
        <Route path="/founder-review" component={FounderReviewPage} />
        <Route path="/invention-families" component={InventionFamiliesPage} />
        <Route path="/portfolio-reconciliation" component={PortfolioReconciliationPage} />
        <Route component={NotFound} />
      </Switch>
    </AppShell>
  );
}

function HomeRedirect() {
  return (
    <>
      <Show when="signed-in">
        <AuthenticatedApp />
      </Show>
      <Show when="signed-out">
        <LandingPage />
      </Show>
    </>
  );
}

function LandingPage() {
  return (
    <div className="min-h-[100dvh] w-full bg-gray-950 text-white flex flex-col items-center justify-center px-6 text-center gap-6">
      <img src={`${basePath}/logo.svg`} alt="VND" className="h-16 w-16" />
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">
          InventoraX OS
        </h1>
        <p className="mt-2 text-gray-400 max-w-md mx-auto">
          The permanent, evidence-grounded system of record for Vikas Datta's
          complete body of inventive work.
        </p>
      </div>
      <a
        href={`${basePath}/sign-in`}
        className="rounded-md bg-white text-gray-900 px-6 py-2.5 font-medium hover:bg-gray-100"
      >
        Sign in
      </a>
    </div>
  );
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: 'Welcome back',
            subtitle: 'Sign in to the Inventor Intelligence OS',
          },
        },
        signUp: {
          start: {
            title: 'Create your account',
            subtitle: 'Set up access to the Inventor Intelligence OS',
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ClerkQueryClientCacheInvalidator />
          <Switch>
            <Route path="/sign-in/*?" component={SignInPage} />
            <Route path="/sign-up/*?" component={SignUpPage} />
            <Route component={HomeRedirect} />
          </Switch>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <ClerkProviderWithRoutes />
    </WouterRouter>
  );
}

export default App;
