import type { Feature } from '@/core/app';
import { HomeView } from './HomeView';

export const homeFeature: Feature = {
  id: 'home',
  name: 'Home',
  description: 'Open recent notes and bookmarks.',
  core: true,
  setup(app) {
    const open = () => { app.workspace.openView('home'); };
    const offs = [
      app.commands.register({ id: 'home:open', name: 'Open home', icon: 'house', run: open }),
      app.workspace.registerView({ type: 'home', icon: 'house', title: () => 'Home', component: (props) => <HomeView app={app} leaf={props.leaf} /> }),
      app.workspace.registerRibbonAction({ id: 'home', title: 'Open home', icon: 'house', onClick: open }),
    ];
    return () => offs.forEach((off) => off());
  },
};
