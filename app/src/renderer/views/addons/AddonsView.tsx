import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Button, Tabs } from "../../components/ui";
import { useNavigation } from "../../shell/navigation";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { usePlugins, useSkills, useMarketplaces } from "../../hooks/useAddons";
import { InstalledTab } from "./InstalledTab";
import { DiscoverTab } from "./DiscoverTab";
import { SkillsTab } from "./SkillsTab";
import { SourcesTab } from "./SourcesTab";
import { ShareDialog } from "./ShareDialog";
import "./Addons.css";

type AddonTab = "installed" | "discover" | "skills" | "sources";

export function AddonsView({ focusInstalled = false }: { focusInstalled?: boolean }) {
  const [tab, setTab] = useState<AddonTab>("installed");
  const { setSkillDirty, leaveSkill } = useNavigation();
  const [sharing, setSharing] = useState(false);
  const plugins = usePlugins();
  const skills = useSkills();
  const sources = useMarketplaces();

  function selectTab(next: AddonTab) {
    if (next === tab) return;
    leaveSkill(() => setTab(next));
  }

  return (
    <>
      <PageHeader
        title="Add-ons"
        description="Manage plugins, skills and their sources."
        actions={<Button icon={ArrowLeftRight} onClick={() => setSharing(true)}>Import / export environment</Button>}
      />
      <PageBody>
        <Tabs<AddonTab>
          label="Add-ons"
          value={tab}
          autoFocusTab={focusInstalled ? "installed" : undefined}
          onChange={selectTab}
          items={[
            { id: "installed", label: "Installed", count: plugins.data?.length },
            { id: "discover", label: "Discover" },
            { id: "skills", label: "Skills", count: skills.data?.length },
            { id: "sources", label: "Sources", count: sources.data?.length }
          ]}
        >
          {tab === "installed" && <InstalledTab onDiscover={() => setTab("discover")} />}
          {tab === "discover" && <DiscoverTab onManageSources={() => setTab("sources")} />}
          {tab === "skills" && <SkillsTab onDirtyChange={setSkillDirty} />}
          {tab === "sources" && <SourcesTab />}
        </Tabs>
      </PageBody>
      {sharing && <ShareDialog open onClose={() => setSharing(false)} />}
    </>
  );
}
