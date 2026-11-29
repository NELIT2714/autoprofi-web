import { ApplicationConfig, inject, TransferState } from '@angular/core';
import { provideRouter, withInMemoryScrolling, withRouterConfig } from '@angular/router';
import { routes } from './app.routes';
import { API_URL, API_URL_STATE } from './core/app';
import { provideHttpClient, withFetch } from '@angular/common/http';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(
      routes,
      withInMemoryScrolling({
        anchorScrolling: 'enabled',
        scrollPositionRestoration: 'enabled',
      }),
      withRouterConfig({ onSameUrlNavigation: 'reload' }),
    ),
    provideHttpClient(withFetch()),
    {
      provide: API_URL,
      useFactory: () => inject(TransferState).get(API_URL_STATE, 'https://api.autoprofi.kh.ua'),
    },
  ],
};
