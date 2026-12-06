import type { WorkspaceTabKind } from '$lib/workspace';

export const SETTINGS_SECTIONS: {
	kind: WorkspaceTabKind;
	label: string;
	shortLabel: string;
	href: string;
}[] = [
	{ kind: 'settings', label: '个人资料', shortLabel: '资', href: '/settings' },
	{ kind: 'settings-speech', label: '语音设置', shortLabel: '语', href: '/settings/speech' },
	{ kind: 'settings-connect', label: '远端连接', shortLabel: '连', href: '/settings/connect' },
	{ kind: 'settings-sync', label: '项目同步', shortLabel: '同', href: '/settings/sync' },
	{ kind: 'settings-collaboration', label: '本地协作', shortLabel: '协', href: '/settings/collaboration' },
	{ kind: 'settings-proxy', label: '网络代理', shortLabel: '代', href: '/settings/proxy' },
	{ kind: 'settings-mcp', label: 'MCP 服务', shortLabel: 'M', href: '/settings/mcp' },
	{ kind: 'settings-server', label: '实例设置', shortLabel: '实', href: '/settings/server' },
];
