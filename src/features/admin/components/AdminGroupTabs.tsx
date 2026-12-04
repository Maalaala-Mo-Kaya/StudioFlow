import React from 'react';
import type { AdminTab } from '../useAdminData';
import { groupOf, rememberPage } from '../adminMenu';

/** The open group's pages as tabs at the top of the admin page (the same as under the group in the sidebar). */
export const AdminGroupTabs: React.FC<{ activeTab: AdminTab; onSelectTab: (tab: AdminTab) => void }> = ({ activeTab, onSelectTab }) => {
  const group = groupOf(activeTab);
  if (group.pages.length < 2) return null;
  return (
    <div role="tablist" aria-label={`${group.label} pages`} className="mb-4 flex flex-wrap gap-2 border-b-2 border-line pb-2">
      {group.pages.map((page) => {
        const Icon = page.icon;
        const selected = page.id === activeTab;
        return (
          <button key={page.id} type="button" role="tab" aria-selected={selected}
            onClick={() => { rememberPage(page.id); onSelectTab(page.id); }}
            className={`btn-tactile inline-flex min-h-10 items-center gap-2 border-2 px-3 text-[11px] font-black uppercase tracking-wider cursor-pointer ${selected
              ? 'border-gold bg-gold-wash text-ink'
              : page.danger ? 'border-red-300 bg-panel text-red-700' : 'border-line bg-panel text-neutral-600 hover:border-gold'}`}>
            <Icon className="size-4" aria-hidden="true" /> {page.label}
          </button>
        );
      })}
    </div>
  );
};
