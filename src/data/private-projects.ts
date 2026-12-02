import type { Project } from './public-projects';

// 非公开项目：手写卡片，只放介绍和技术栈，不给代码链接。
export const privateProjects: Project[] = [
	{
		name: '声库 music-library',
		description: 'Windows K-pop 资料库、发行时间线、关系图与本地音乐管理（个人私用）。',
		stack: 'C#',
		private: true,
	},
	{
		name: '片造物 PIANZAOWU',
		description: '把日常，拼成好玩。图片创作、生活工具与个人记录。',
		stack: 'JavaScript',
		private: true,
	},
	{
		name: '小格游',
		description: '数独与格子里的益智小游戏。',
		stack: 'JavaScript',
		private: true,
	},
	{
		name: 'macKit',
		description: '自用的 macOS 27 菜单栏工具箱。',
		stack: 'Swift',
		private: true,
	},
];
