import type { Feature } from '@/core/app';
import { homeActivity } from './activity';
import { HomeView } from './HomeView';

export const homeFeature: Feature = {
  id: 'home',
  name: 'Home',
  description: 'Open recent notes and bookmarks.',
  core: true,
  setup(app) {
    const open = () => { app.workspace.openView('home'); };
    let activity: ReturnType<typeof homeActivity> | undefined;
    const offs = [
      app.commands.register({ id: 'home:open', name: 'Open home', icon: 'house', run: open }),
      app.workspace.registerView({ type: 'home', icon: 'house', title: () => 'Home', component: () => <HomeView app={app} activity={activity ??= homeActivity(app)} /> }),
      app.workspace.registerRibbonAction({ id: 'home', title: 'Open home', icon: 'house', onClick: open }),
    ];
    return () => {
      activity?.dispose();
      offs.forEach((off) => off());
    };
  },
};
