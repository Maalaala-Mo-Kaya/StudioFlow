import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import type { AdminTab } from '../useAdminData';
import { ADMIN_GROUPS, groupOf, lastPageOf, pageOf, rememberPage, type AdminGroup } from '../adminMenu';

interface AdminSidebarNavProps {
  activeTab: AdminTab;
  onSelectTab: (tab: AdminTab) => void;
  studentCount?: number;
  packageCount?: number;
}


export const AdminSidebarNav: React.FC<AdminSidebarNavProps> = ({
  activeTab,
  onSelectTab,
  studentCount,
  packageCount,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isMobileModal, setIsMobileModal] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches,
  );
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 768px)');
    const updateMobileMode = () => setIsMobileModal(mediaQuery.matches);

    updateMobileMode();
    mediaQuery.addEventListener('change', updateMobileMode);
    return () => mediaQuery.removeEventListener('change', updateMobileMode);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen || !isMobileModal) return;

    const originalOverflow = document.body.style.overflow;
    const menuTrigger = menuTriggerRef.current;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileMenuOpen(false);
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current) return;

      const focusableElements = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);

      if (focusableElements.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      } else if (!dialogRef.current.contains(document.activeElement)) {
        event.preventDefault();
        firstElement.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
      menuTrigger?.focus();
    };
  }, [isMobileModal, mobileMenuOpen]);

  const badgeOf = (group: AdminGroup) =>
    group.badge === 'students' ? studentCount : group.badge === 'packages' ? packageCount : undefined;
  const activeGroup = groupOf(activeTab);
  const activePage = pageOf(activeTab);

  const select = (tab: AdminTab) => {
    rememberPage(tab);
    onSelectTab(tab);
    setMobileMenuOpen(false);
  };
  // Desktop: the sidebar can be folded to its icons (more room for the page); kept on this device.
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('studioflow-admin-nav-collapsed') === '1'; } catch { return false; }
  });
  const toggleCollapsed = () => setCollapsed((value) => {
    try { localStorage.setItem('studioflow-admin-nav-collapsed', value ? '0' : '1'); } catch { /* this visit only */ }
    return !value;
  });

  // A group opens the page used last in it (the first page the first time).
  const openGroup = (group: AdminGroup) => select(group.id === activeGroup.id ? activeTab : lastPageOf(group));
  // The open group's header folds its pages away (arrow up) and opens them again (arrow down).
  const [foldedGroup, setFoldedGroup] = useState<string | null>(null);
  useEffect(() => setFoldedGroup(null), [activeGroup.id]);
  const clickGroup = (group: AdminGroup) => {
    if (group.id === activeGroup.id) setFoldedGroup((current) => (current === group.id ? null : group.id));
    else openGroup(group);
  };

  // The name beside an icon, shown at once on hover or keyboard focus.
  const tip = 'pointer-events-none absolute left-full top-1/2 z-50 ml-4 hidden -translate-y-1/2 whitespace-nowrap border-2 border-gold bg-panel px-2 py-1 text-[10px] font-black uppercase tracking-wider text-ink shadow-lux group-hover/tip:block group-focus-visible/tip:block';
  /** The groups, with the open group's pages under it. `compact`: the mobile drawer. `iconOnly`: the folded sidebar. */
  const menu = (compact: boolean, iconOnly = false) => ADMIN_GROUPS.map((group) => {
    const open = group.id === activeGroup.id;
    const showPages = open && foldedGroup !== group.id;
    const Icon = group.icon;
    const badge = badgeOf(group);
    if (iconOnly) {
      // The open group and its pages share one gold box; pages sit beside a gold line.
      return (
        <div key={group.id} className={`border-2 ${open ? 'border-gold bg-gold-wash p-0.5' : 'border-transparent'}`}>
          <button type="button" onClick={() => openGroup(group)} aria-expanded={open} aria-label={group.label}
            className={`group/tip btn-tactile relative w-full min-h-[44px] flex items-center justify-center border cursor-pointer ${open
              ? 'bg-gold text-on-gold border-gold'
              : 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line hover:bg-neutral-100'}`}>
            <Icon className="w-5 h-5" />
            {badge !== undefined && badge > 0 && (
              <span className={`absolute right-0.5 top-0.5 px-1 text-[8px] font-black leading-tight ${open ? 'bg-panel text-ink' : 'bg-gold text-on-gold'}`}>{badge}</span>
            )}
            {/* A closed group has pages inside. */}
            {!open && <span aria-hidden="true" className="absolute bottom-1 right-1 size-1.5 rounded-full bg-gold" />}
            <span aria-hidden="true" className={tip}>{group.label}</span>
          </button>
          {/* Always drawn, so the pages slide open and closed (clip, not hidden: the name label shows beside them). */}
          <div className={`grid motion-safe:transition-[grid-template-rows,visibility] motion-safe:duration-200 ${open ? 'visible grid-rows-[1fr]' : 'invisible grid-rows-[0fr]'}`}>
            <div className="min-h-0 overflow-y-clip">
              <div className="mt-1 ml-0.5 space-y-0.5 border-l-[3px] border-gold pl-1">
                {group.pages.map((page) => {
                  const PageIcon = page.icon;
                  const selected = page.id === activeTab;
                  return (
                    <button key={page.id} type="button" onClick={() => select(page.id)} aria-current={selected ? 'page' : undefined}
                      aria-label={page.label}
                      className={`group/tip relative w-full min-h-[32px] flex items-center justify-center cursor-pointer ${selected
                        ? 'bg-gold text-on-gold'
                        : page.danger ? 'text-red-700 hover:bg-canvas' : 'text-neutral-600 hover:bg-canvas hover:text-ink'}`}>
                      <PageIcon className="w-3.5 h-3.5" />
                      <span aria-hidden="true" className={tip}>{group.label} › {page.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div key={group.id} className="space-y-1">
        <button type="button" onClick={() => clickGroup(group)} aria-expanded={showPages}
          className={`btn-tactile w-full ${compact ? 'min-h-[42px] py-2' : 'min-h-[44px] py-2.5'} px-3 flex items-center justify-between border text-left cursor-pointer transition-all ${open
            ? 'bg-obsidian text-gold border-line font-black shadow-lux-gold'
            : 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line hover:bg-neutral-100'}`}>
          <span className="flex items-center gap-2.5 min-w-0">
            <Icon className="w-4 h-4 shrink-0" />
            <span className="text-[11px] uppercase tracking-wider truncate">{group.label}</span>
          </span>
          <span className="flex items-center gap-1 shrink-0 ml-1">
            {badge !== undefined && (
              <span className={`text-[9px] font-mono px-1.5 py-0.5 ${open ? 'bg-gold text-on-gold font-black' : 'bg-neutral-200 text-neutral-700 font-bold'}`}>{badge}</span>
            )}
            {open ? (showPages ? <ChevronDown className="w-3.5 h-3.5 text-gold" /> : <ChevronUp className="w-3.5 h-3.5 text-gold" />) : <ChevronRight className="w-3.5 h-3.5 text-neutral-400" />}
          </span>
        </button>
        {showPages && (
          <div className="ml-4 space-y-1 border-l-2 border-gold/40 pl-2">
            {group.pages.map((page) => {
              const PageIcon = page.icon;
              const selected = page.id === activeTab;
              return (
                <button key={page.id} type="button" onClick={() => select(page.id)} aria-current={selected ? 'page' : undefined}
                  className={`btn-tactile w-full min-h-[36px] py-1.5 px-3 flex items-center gap-2.5 border text-left cursor-pointer animate-enter ${selected
                    ? 'bg-gold-wash text-ink border-gold font-black'
                    : page.danger ? 'bg-canvas text-red-700 border-red-300 hover:border-red-600'
                      : 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line'}`}>
                  <PageIcon className="w-3.5 h-3.5 shrink-0" />
                  <span className="text-[10px] uppercase tracking-wider truncate">{page.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  });

  return (
    <>
      {/* Mobile Top Header Dropdown / Toggle */}
      <div className="lg:hidden mb-4 w-full bg-panel border-2 border-line shadow-lux p-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <activePage.icon className="w-4 h-4 text-gold" />
          <span className="font-mono text-xs font-black uppercase text-ink truncate">
            {activeGroup.label} · {activePage.label}
          </span>
        </div>
        <button
          ref={menuTriggerRef}
          type="button"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-expanded={mobileMenuOpen}
          aria-haspopup={isMobileModal ? 'dialog' : undefined}
          aria-controls="admin-mobile-navigation"
          className="btn-tactile flex items-center gap-1.5 px-3 py-1.5 bg-obsidian text-gold text-[10px] font-black uppercase tracking-wider cursor-pointer"
        >
          {mobileMenuOpen ? (
            <>
              <X className="w-3.5 h-3.5 max-[768px]:hidden" />
              <Menu className="hidden w-3.5 h-3.5 max-[768px]:block" />
            </>
          ) : (
            <Menu className="w-3.5 h-3.5" />
          )}
          <span className="max-[768px]:hidden">{mobileMenuOpen ? 'Close Menu' : 'Sections'}</span>
          <span className="hidden max-[768px]:inline">Sections</span>
        </button>
      </div>

      {/* Mobile Collapsible Drawer */}
      {mobileMenuOpen && (
        <>
          <div
            aria-hidden="true"
            className="hidden max-[768px]:block fixed inset-0 z-40 bg-[rgba(0,0,0,0.6)]"
          />
          <div
            ref={dialogRef}
            id="admin-mobile-navigation"
            role={isMobileModal ? 'dialog' : undefined}
            aria-modal={isMobileModal ? true : undefined}
            aria-labelledby={isMobileModal ? 'admin-mobile-navigation-title' : undefined}
            tabIndex={isMobileModal ? -1 : undefined}
            className="lg:hidden mb-4 bg-canvas border-2 border-line shadow-lux p-2 font-mono text-xs animate-enter max-[768px]:animate-none max-[768px]:fixed max-[768px]:z-50 max-[768px]:top-6 max-[768px]:left-1/2 max-[768px]:-translate-x-1/2 max-[768px]:w-[calc(100vw-32px)] max-[768px]:max-w-[430px] max-[768px]:max-h-[calc(100dvh-48px)] max-[768px]:mb-0 max-[768px]:flex max-[768px]:flex-col"
          >
            <div className="hidden max-[768px]:flex sticky top-0 z-10 items-center justify-between gap-3 mb-2 p-2 bg-canvas border-b-2 border-line">
              <span id="admin-mobile-navigation-title" className="font-black uppercase tracking-wider text-ink">
                Admin Sections
              </span>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="btn-tactile shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-obsidian text-gold text-[10px] font-black uppercase tracking-wider cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>Close</span>
              </button>
            </div>

            <div className="space-y-1.5 max-[768px]:overflow-y-auto max-[768px]:overscroll-contain max-[768px]:pr-1">
              {menu(true)}
            </div>
          </div>
        </>
      )}

      {/* Desktop Persistent Vertical Sidebar */}
      <nav
        aria-label="Admin Sections"
        className={`hidden lg:flex flex-col justify-between ${collapsed ? 'w-16 p-1.5 z-30' : 'w-64 p-3'} shrink-0 bg-panel border-2 border-line shadow-lux font-mono text-xs space-y-4 self-start sticky top-6 transition-[width]`}
      >
        <div>
          <div className={`pb-2.5 mb-3 border-b-2 border-line flex items-center ${collapsed ? 'justify-center' : 'justify-between gap-2'}`}>
            {!collapsed && (
              <span className="text-[10px] font-black uppercase tracking-[0.2em] text-gold-soft">
                Admin Sections
              </span>
            )}
            <button type="button" onClick={toggleCollapsed} aria-pressed={collapsed}
              aria-label={collapsed ? 'Show the menu names' : 'Hide the menu names (icons only)'}
              title={collapsed ? 'Show the menu' : 'Icons only'}
              className="btn-tactile inline-flex size-8 shrink-0 items-center justify-center border border-line bg-canvas text-gold cursor-pointer hover:border-gold">
              {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
          </div>

          <div className="space-y-1.5">
            {menu(false, collapsed)}
          </div>
        </div>

        {/* Studio Branding / System Version */}
        {collapsed ? (
          <div className="pt-3 border-t border-neutral-200 flex justify-center" title="StudioFlow v2 · LAN Ready">
            <span aria-label="LAN Ready" className="size-2 rounded-full bg-emerald-600" />
          </div>
        ) : (
          <div className="pt-3 border-t border-neutral-200 text-[10px] text-neutral-400 flex items-center justify-between">
            <span className="font-bold uppercase tracking-wider text-neutral-600">StudioFlow v2</span>
            <span className="font-mono text-emerald-600 font-bold">● LAN Ready</span>
          </div>
        )}
      </nav>
    </>
  );
};
