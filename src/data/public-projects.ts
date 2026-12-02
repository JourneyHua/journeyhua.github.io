export interface Project {
	name: string;
	description: string;
	stack: string;
	url?: string;
	private?: boolean;
}

export const publicProjects: Project[] = [
	{
		name: 'WinKit',
		description: 'Windows 11 系统管家：右键菜单（此电脑 / 导航栏）与注册表体检，所有改动带快照可回滚。',
		stack: 'C#',
		url: 'https://github.com/JourneyHua/WinKit',
	},
	{
		name: '7zipContext',
		description: '给 7-Zip 补一套干净的 Windows 11 右键菜单（现代菜单动词 + 经典菜单内联预览树）。',
		stack: 'C#',
		url: 'https://github.com/JourneyHua/7zipContext',
	},
	{
		name: 'shengku-dist',
		description: '声库 Shengku 的 Windows x64 正式分发仓库：便携包、SHA256 校验及应用内更新。',
		stack: 'Windows x64',
		url: 'https://github.com/JourneyHua/shengku-dist',
	},
];
