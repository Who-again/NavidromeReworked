import { createRootRoute, createRoute, createRouter, lazyRouteComponent } from '@tanstack/react-router';
import { AppShell } from '@/components/layout/AppShell';
import { parseAlbumsSearch, type AlbumsSearchParams } from '@/lib/subsonic/albumsFilter';
import { HomeView } from '@/routes/HomeView';

const AlbumsView = lazyRouteComponent(() => import('@/routes/AlbumsView'), 'AlbumsView');
const AlbumDetailView = lazyRouteComponent(() => import('@/routes/AlbumDetailView'), 'AlbumDetailView');
const ArtistsView = lazyRouteComponent(() => import('@/routes/ArtistsView'), 'ArtistsView');
const ArtistDetailView = lazyRouteComponent(() => import('@/routes/ArtistDetailView'), 'ArtistDetailView');
const SongsView = lazyRouteComponent(() => import('@/routes/SongsView'), 'SongsView');
const PlaylistsView = lazyRouteComponent(() => import('@/routes/PlaylistsView'), 'PlaylistsView');
const PlaylistDetailView = lazyRouteComponent(() => import('@/routes/PlaylistDetailView'), 'PlaylistDetailView');
const FavoritesView = lazyRouteComponent(() => import('@/routes/FavoritesView'), 'FavoritesView');
const GenresView = lazyRouteComponent(() => import('@/routes/GenresView'), 'GenresView');
const RadioView = lazyRouteComponent(() => import('@/routes/RadioView'), 'RadioView');
const SharesView = lazyRouteComponent(() => import('@/routes/SharesView'), 'SharesView');
const ImporterView = lazyRouteComponent(() => import('@/routes/ImporterView'), 'ImporterView');
const SettingsView = lazyRouteComponent(() => import('@/routes/SettingsView'), 'SettingsView');
const StatsView = lazyRouteComponent(() => import('@/routes/StatsView'), 'StatsView');
const DuplicatesView = lazyRouteComponent(() => import('@/routes/DuplicatesView'), 'DuplicatesView');
const JamView = lazyRouteComponent(() => import('@/routes/JamView'), 'JamView');
const SmartPlaylistDetailView = lazyRouteComponent(
  () => import('@/routes/SmartPlaylistDetailView'),
  'SmartPlaylistDetailView',
);

const rootRoute = createRootRoute({
  component: AppShell,
});

const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomeView });
const albumsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/albums',
  validateSearch: (search: Record<string, unknown>): AlbumsSearchParams => parseAlbumsSearch(search),
  component: AlbumsView,
});
const albumDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/albums/$albumId',
  component: AlbumDetailView,
});
const artistsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/artists', component: ArtistsView });
const artistDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/artists/$artistId',
  component: ArtistDetailView,
});
const songsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/songs',
  validateSearch: (search: Record<string, unknown>): { genre?: string } => ({
    genre: typeof search.genre === 'string' ? search.genre : undefined,
  }),
  component: SongsView,
});
const playlistsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/playlists',
  component: PlaylistsView,
});
const playlistDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/playlists/$playlistId',
  component: PlaylistDetailView,
});
const favoritesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/favorites',
  component: FavoritesView,
});
const genresRoute = createRoute({ getParentRoute: () => rootRoute, path: '/genres', component: GenresView });
const radioRoute = createRoute({ getParentRoute: () => rootRoute, path: '/radio', component: RadioView });
const sharesRoute = createRoute({ getParentRoute: () => rootRoute, path: '/shares', component: SharesView });
const importerRoute = createRoute({ getParentRoute: () => rootRoute, path: '/importer', component: ImporterView });
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: (search: Record<string, unknown>): { section?: string; tab?: string } => ({
    section: typeof search.section === 'string' ? search.section : undefined,
    tab: typeof search.tab === 'string' ? search.tab : undefined,
  }),
  component: SettingsView,
});
const statsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/stats',
  component: StatsView,
});
const duplicatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/duplicates',
  component: DuplicatesView,
});
const jamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/jam',
  component: JamView,
});
const smartPlaylistDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/smart-playlists/$smartPlaylistId',
  component: SmartPlaylistDetailView,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  albumsRoute,
  albumDetailRoute,
  artistsRoute,
  artistDetailRoute,
  songsRoute,
  playlistsRoute,
  playlistDetailRoute,
  smartPlaylistDetailRoute,
  favoritesRoute,
  genresRoute,
  radioRoute,
  sharesRoute,
  statsRoute,
  duplicatesRoute,
  jamRoute,
  importerRoute,
  settingsRoute,
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
