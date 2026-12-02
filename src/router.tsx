import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { AppShell } from '@/components/layout/AppShell';
import { parseAlbumsSearch, type AlbumsSearchParams } from '@/lib/subsonic/albumsFilter';
import { HomeView } from '@/routes/HomeView';
import { AlbumsView } from '@/routes/AlbumsView';
import { AlbumDetailView } from '@/routes/AlbumDetailView';
import { ArtistsView } from '@/routes/ArtistsView';
import { ArtistDetailView } from '@/routes/ArtistDetailView';
import { SongsView } from '@/routes/SongsView';
import { PlaylistsView } from '@/routes/PlaylistsView';
import { PlaylistDetailView } from '@/routes/PlaylistDetailView';
import { FavoritesView } from '@/routes/FavoritesView';
import { GenresView } from '@/routes/GenresView';
import { RadioView } from '@/routes/RadioView';
import { SharesView } from '@/routes/SharesView';
import { ImporterView } from '@/routes/ImporterView';
import { SettingsView } from '@/routes/SettingsView';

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

const routeTree = rootRoute.addChildren([
  indexRoute,
  albumsRoute,
  albumDetailRoute,
  artistsRoute,
  artistDetailRoute,
  songsRoute,
  playlistsRoute,
  playlistDetailRoute,
  favoritesRoute,
  genresRoute,
  radioRoute,
  sharesRoute,
  importerRoute,
  settingsRoute,
]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
