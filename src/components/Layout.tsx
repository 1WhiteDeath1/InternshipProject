import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission, getHomePath } from '@/contexts/auth-context';
import { useTheme } from '@/contexts/useTheme';
import { useFeatures } from '@/contexts/useFeatures';
import api from '@/lib/api';
import { navItems } from '@/lib/navConfig';
import {
  Bell, LogOut, Sun, Moon, MoreHorizontal, MessageSquare,
  Plus, Receipt as ReceiptIcon, Camera, ShieldAlert, RefreshCw, UtensilsCrossed as OrderIcon, UserCircle2, IdCard,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  SidebarProvider, Sidebar, SidebarHeader, SidebarContent, SidebarFooter,
  SidebarMenu, SidebarMenuItem, SidebarMenuButton, SidebarMenuBadge, SidebarTrigger, SidebarInset,
  SidebarGroup, SidebarGroupLabel, SidebarGroupContent,
} from '@/components/ui/sidebar';
import type { NavItem } from '@/lib/navConfig';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { QuickBookingModal } from '@/components/QuickBookingModal';
import { QuickChargeModal } from '@/components/QuickChargeModal';
import { QuickAddAttendantModal } from '@/components/QuickAddAttendantModal';
import { QuickAddMemberModal } from '@/components/QuickAddMemberModal';
import { QuickIncidentModal } from '@/components/QuickIncidentModal';
import { TopBarSlotContext } from '@/components/topbar-slot';

// Top-bar "fast action" shortcuts - each is a create/act-now action for one
// module, restricted to the pages that belong to that module (matched by
// path prefix) so a Kitchen order button never shows up while looking at
// Security, and vice versa. `variant` defaults to 'default'.
const quickActionDefs: {
  key: string; label: string; icon: typeof Plus; match: (path: string) => boolean; variant?: 'default' | 'secondary';
  permission?: { module: string; action: string };
}[] = [
  // Every shortcut carries the permission its action needs, not just a path
  // match: several pages are open to roles that can only VIEW them (Manager
  // on Customer Billing and Members, Clerk on Members, Booking NCO on Mess
  // Billing), and a shortcut they can see but not use just ends in a 403.
  { key: 'booking', label: 'New Booking', icon: Plus, match: p => p.startsWith('/bookings'), permission: { module: 'bookings', action: 'create' } },
  { key: 'charge', label: 'Log Charge', icon: ReceiptIcon, match: p => p.startsWith('/billing'), variant: 'secondary', permission: { module: 'billing', action: 'create' } },
  { key: 'scan', label: 'Scan Receipt', icon: Camera, match: p => p.startsWith('/stock'), permission: { module: 'inventory', action: 'create' } },
  { key: 'attendant', label: 'Add Attendant', icon: UserCircle2, match: p => p.startsWith('/attendants'), permission: { module: 'attendants', action: 'create' } },
  { key: 'member', label: 'Add Member', icon: IdCard, match: p => p.startsWith('/members'), permission: { module: 'members', action: 'create' } },
  { key: 'incident', label: 'Report Incident', icon: ShieldAlert, match: p => p.startsWith('/security'), permission: { module: 'security', action: 'create' } },
  { key: 'alacarte', label: 'Special Order', icon: OrderIcon, match: p => p.startsWith('/kitchen'), permission: { module: 'kitchen', action: 'create' } },
  { key: 'generate', label: 'Generate Bills', icon: RefreshCw, match: p => p.startsWith('/mess-billing'), permission: { module: 'mess_billing', action: 'create' } },
];

function QuickActionsDropdown({ actions, onSelect }: {
  actions: typeof quickActionDefs;
  onSelect: (key: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className="sm:hidden">
          <MoreHorizontal size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map(action => {
          const Icon = action.icon;
          return (
            <DropdownMenuItem key={action.key} onClick={() => onSelect(action.key)}>
              <Icon size={15} className="mr-2" /> {action.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarNav() {
  const { user } = useAuth();
  const { isEnabled } = useFeatures();
  const navigate = useNavigate();
  const location = useLocation();
  const [alertCount, setAlertCount] = useState(0);
  const [directiveCount, setDirectiveCount] = useState(0);
  const [exportReadyCount, setExportReadyCount] = useState(0);

  useEffect(() => {
    // Alerts and Approvals share one nav item/badge now (Alerts.tsx, tabbed)
    // - sum unread alerts with pending approvals so the sidebar badge still
    // reflects everything that nav item's badge historically covered across
    // both former pages, gated on whichever of the three permissions the
    // user actually has (mirrors navConfig's requiredPermissionAny there).
    const canAlerts = hasPermission(user, 'alerts', 'view');
    const canBillingApprove = hasPermission(user, 'billing', 'approve');
    const canMenuApprove = hasPermission(user, 'menu', 'approve');
    // Data Export: pending requests (approvers) join the Alerts badge;
    // approved-but-not-downloaded ones badge the Data Export item.
    const canExports = hasPermission(user, 'data_exports', 'view');
    if (!canAlerts && !canBillingApprove && !canMenuApprove && !canExports) return;
    const fetchCount = async () => {
      try {
        const [alertsRes, billRes, menuRes, exportRes] = await Promise.all([
          canAlerts ? api.get('/alerts/unread-count') : Promise.resolve({ data: { count: 0 } }),
          canBillingApprove ? api.get('/billing/edit-requests?status=pending') : Promise.resolve({ data: [] }),
          canMenuApprove ? api.get('/kitchen/menu/edit-requests?status=pending') : Promise.resolve({ data: [] }),
          canExports ? api.get('/exports/requests/summary') : Promise.resolve({ data: { pending: 0, ready: 0 } }),
        ]);
        setAlertCount(alertsRes.data.count + (billRes.data?.length || 0) + (menuRes.data?.length || 0) + (exportRes.data?.pending || 0));
        setExportReadyCount(exportRes.data?.ready || 0);
      } catch { /* silent - badge just stays at its last known value */ }
    };
    fetchCount();
    const interval = setInterval(fetchCount, 30000);
    return () => clearInterval(interval);
  }, [user]);

  useEffect(() => {
    if (!hasPermission(user, 'directives', 'view')) return;
    const fetchDirectives = async () => {
      try {
        const res = await api.get('/directives/unread-count');
        setDirectiveCount(res.data.count);
      } catch { /* silent - badge just stays at its last known value */ }
    };
    fetchDirectives();
    const interval = setInterval(fetchDirectives, 30000);
    return () => clearInterval(interval);
  }, [user]);

  const homePath = getHomePath(user);
  const noDashboard = homePath !== '/dashboard';

  const filteredNav = navItems.filter(item => {
    if (item.hidden) return false;
    if (item.path === '/dashboard' && noDashboard) return false;
    if (item.requiredPermission && !hasPermission(user, item.requiredPermission.module, item.requiredPermission.action)) return false;
    if (item.requiredPermissionAny && !item.requiredPermissionAny.some(p => hasPermission(user, p.module, p.action))) return false;
    if (item.requiredPermissionAll && !item.requiredPermissionAll.every(p => hasPermission(user, p.module, p.action))) return false;
    if (item.feature && !isEnabled(item.feature)) return false;
    return true;
  });

  const renderItem = (item: NavItem) => {
    const isActive = location.pathname === item.path;
    const Icon = item.icon;
    const badgeCount = item.badge === 'alertCount' ? alertCount : item.badge === 'directiveCount' ? directiveCount : item.badge === 'exportReadyCount' ? exportReadyCount : 0;
    return (
      <SidebarMenuItem key={item.path}>
        <SidebarMenuButton isActive={isActive} tooltip={item.label} onClick={() => navigate(item.path)}>
          <Icon />
          <span>{item.label}</span>
        </SidebarMenuButton>
        {badgeCount > 0 && (
          <SidebarMenuBadge className={item.badge === 'alertCount' ? 'bg-red-500 text-white' : item.badge === 'exportReadyCount' ? 'bg-emerald-600 text-white' : 'bg-violet-500 text-white'}>
            {badgeCount}
          </SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    );
  };

  // Fold the flat, already-ordered filteredNav into contiguous runs sharing
  // the same NavItem.group (shadcn's SidebarGroup pattern) - Dashboard has
  // no group and renders as a bare, unlabeled SidebarMenu above the rest.
  // Runs stay contiguous because navConfig.tsx's array order already keeps
  // each group's items together; filtering only ever removes items, it
  // never reorders them.
  const groups: { label: string | null; items: NavItem[] }[] = [];
  for (const item of filteredNav) {
    const label = item.group ?? null;
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }

  return (
    <>
      {groups.map((g, i) =>
        g.label === null ? (
          <SidebarMenu key={`ungrouped-${i}`}>{g.items.map(renderItem)}</SidebarMenu>
        ) : (
          <SidebarGroup key={g.label}>
            <SidebarGroupLabel>{g.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>{g.items.map(renderItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )
      )}
    </>
  );
}

export default function Layout() {
  const { user, logout, loading } = useAuth();
  const { darkMode, toggleDarkMode } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [quickBookingOpen, setQuickBookingOpen] = useState(false);
  const [quickChargeOpen, setQuickChargeOpen] = useState(false);
  const [quickAttendantOpen, setQuickAttendantOpen] = useState(false);
  const [quickMemberOpen, setQuickMemberOpen] = useState(false);
  const [quickIncidentOpen, setQuickIncidentOpen] = useState(false);
  // Where the current page may put its own small top-bar actions.
  const [topBarSlot, setTopBarSlot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!loading && !user) navigate('/login');
  }, [user, loading, navigate]);

  const homePath = getHomePath(user);
  const noDashboard = homePath !== '/dashboard';

  // Booking NCO has no Dashboard of its own - bounce back to their real home
  // if they land on /dashboard anyway (direct URL, stale link, browser back).
  useEffect(() => {
    if (!loading && user && noDashboard && location.pathname === '/dashboard') navigate(homePath, { replace: true });
  }, [user, loading, noDashboard, homePath, location.pathname, navigate]);

  if (loading || !user) return null;

  const quickActionHandlers: Record<string, () => void> = {
    booking: () => setQuickBookingOpen(true),
    charge: () => setQuickChargeOpen(true),
    scan: () => navigate('/stock', { state: { openScan: true } }),
    attendant: () => setQuickAttendantOpen(true),
    member: () => setQuickMemberOpen(true),
    incident: () => setQuickIncidentOpen(true),
    alacarte: () => navigate('/kitchen', { state: { openSpecialOrder: true } }),
    generate: () => navigate('/mess-billing', { state: { autoGenerate: true } }),
  };
  const activeQuickActions = quickActionDefs.filter(a =>
    a.match(location.pathname) && (!a.permission || hasPermission(user, a.permission.module, a.permission.action)));

  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader className="h-16 flex-row items-center justify-center px-4 group-data-[collapsible=icon]:px-0">
          <span className="text-xl font-bold tracking-tight text-sidebar-foreground group-data-[collapsible=icon]:hidden">EME MESS</span>
          <span className="hidden text-lg font-bold text-sidebar-foreground group-data-[collapsible=icon]:!block">E</span>
        </SidebarHeader>
        <SidebarContent className="px-2 py-2">
          <SidebarNav />
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip={darkMode ? 'Light Mode' : 'Dark Mode'} onClick={toggleDarkMode}>
                {darkMode ? <Sun /> : <Moon />}
                <span>{darkMode ? 'Light Mode' : 'Dark Mode'}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip="Logout" onClick={logout} className="text-destructive hover:bg-destructive/10 hover:text-destructive">
                <LogOut />
                <span>Logout</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>

      {/* min-w-0: a wide table scrolls inside the page instead of widening the whole app past the window */}
      <SidebarInset className="min-w-0">
        {/* Top Bar */}
        <header className="h-16 bg-card border-b border-border flex items-center px-4 sm:px-6 justify-between flex-shrink-0 gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <SidebarTrigger />
            <div className="flex items-center gap-2 text-base text-muted-foreground min-w-0">
              {location.pathname !== homePath && (
                <>
                  <button onClick={() => navigate(homePath)} className="hover:text-primary transition-colors hidden sm:block">Home</button>
                  <span className="hidden sm:block">/</span>
                  <span className="text-foreground font-medium capitalize truncate">
                    {location.pathname.slice(1).replace(/-/g, ' ')}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            <div ref={setTopBarSlot} className="flex items-center empty:hidden" />
            {activeQuickActions.length > 0 && (
              <div className="flex items-center gap-2">
                {activeQuickActions.map(action => {
                  const Icon = action.icon;
                  return (
                    <Button key={action.key} size="sm" variant={action.variant || 'default'} onClick={quickActionHandlers[action.key]}
                      className="hidden sm:inline-flex">
                      <Icon size={15} className="mr-1" /> {action.label}
                    </Button>
                  );
                })}
                {/* Below sm, quick actions collapse into a dropdown instead of
                    disappearing entirely - a phone-carrying front desk is
                    exactly where a fast "New Booking" button matters most. */}
                <QuickActionsDropdown actions={activeQuickActions} onSelect={key => quickActionHandlers[key]()} />
              </div>
            )}
            {hasPermission(user, 'directives', 'view') && (
              <Button size="sm" variant="outline" onClick={() => navigate('/directives')} className="hidden sm:inline-flex">
                <MessageSquare size={15} className="mr-1" /> Directives
              </Button>
            )}
            {hasPermission(user, 'alerts', 'view') && (
              <button
                onClick={() => navigate('/alerts')}
                className="relative p-2 rounded-lg hover:bg-accent transition-colors"
              >
                <Bell size={22} className="text-muted-foreground" />
              </button>
            )}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted">
              <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center text-primary-foreground text-sm font-bold">
                {user.full_name?.charAt(0)?.toUpperCase() || 'U'}
              </div>
              <div className="hidden md:block">
                <p className="text-base font-medium text-foreground leading-tight">{user.full_name}</p>
                <p className="text-sm text-muted-foreground leading-tight">{user.role_name}</p>
              </div>
            </div>
          </div>
        </header>

        {/* Page Content */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <TopBarSlotContext.Provider value={topBarSlot}>
            <Outlet />
          </TopBarSlotContext.Provider>
        </main>
      </SidebarInset>

      <QuickBookingModal open={quickBookingOpen} onOpenChange={setQuickBookingOpen} />
      <QuickChargeModal open={quickChargeOpen} onOpenChange={setQuickChargeOpen} />
      <QuickAddAttendantModal open={quickAttendantOpen} onOpenChange={setQuickAttendantOpen} />
      <QuickAddMemberModal open={quickMemberOpen} onOpenChange={setQuickMemberOpen} />
      <QuickIncidentModal open={quickIncidentOpen} onOpenChange={setQuickIncidentOpen} />
    </SidebarProvider>
  );
}
