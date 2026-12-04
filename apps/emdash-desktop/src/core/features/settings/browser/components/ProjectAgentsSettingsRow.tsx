import { Switch } from '@emdash/ui/react/primitives';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import { SettingRow } from './SettingRow';

/**
 * The switch for the Project Agents feature (fork feature, see
 * agents/integrations/project-agent/README.md). Off hides it everywhere; teams that are
 * running keep running and show again when it is turned back on.
 */
export function ProjectAgentsSettingsRow() {
  const { value, update, isLoading, isSaving } = useAppSettingsKey('projectAgents');
  const title = 'Project Agents';

  return (
    <SettingRow
      title={title}
      description="A manager agent per project that starts worker agents, hands them your rules and collects their findings. Turning this off hides Project Agents; it does not stop ones that are running."
      control={
        <Switch
          aria-label={title}
          checked={value?.enabled ?? true}
          disabled={isLoading || isSaving}
          onCheckedChange={(checked) => update({ enabled: checked })}
        />
      }
    />
  );
}
