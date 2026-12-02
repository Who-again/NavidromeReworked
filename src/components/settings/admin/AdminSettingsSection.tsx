import { useState } from 'react';
import { filterAdminTabs } from '@/lib/modules/adminTabs';
import { useModuleContext } from '@/lib/modules/useModuleContext';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function AdminSettingsSection() {
  const { ctx } = useModuleContext();
  const visibleTabs = filterAdminTabs(ctx);
  const [selectedTab, setSelectedTab] = useState<string>(visibleTabs[0]?.id ?? 'users');

  const activeTab =
    visibleTabs.find((tab) => tab.id === selectedTab)?.id ?? visibleTabs[0]?.id ?? 'users';

  if (visibleTabs.length === 0) {
    return null;
  }

  return (
    <Tabs value={activeTab} onValueChange={setSelectedTab} className="space-y-4">
      <TabsList className="w-full justify-start overflow-x-auto sm:w-fit">
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <TabsTrigger key={tab.id} value={tab.id} className="gap-1.5 text-xs">
              <Icon className="size-3.5" />
              <span>{tab.label}</span>
            </TabsTrigger>
          );
        })}
      </TabsList>

      {visibleTabs.map((tab) => {
        const TabComponent = tab.component;
        return (
          <TabsContent key={tab.id} value={tab.id} className="mt-0">
            <TabComponent />
          </TabsContent>
        );
      })}
    </Tabs>
  );
}
