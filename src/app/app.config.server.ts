import {
  ApplicationConfig,
  inject,
  mergeApplicationConfig,
  provideAppInitializer,
  TransferState,
} from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';
import { appConfig } from './app.config';
import { API_URL, API_URL_STATE } from './core/app';
import { serverRoutes } from './app.routes.server';

const publicUrl = process.env['API_URL'];
if (!publicUrl) {
  throw new Error('API_URL environment variable is not set');
}

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    provideAppInitializer(() => inject(TransferState).set(API_URL_STATE, publicUrl)),
    { provide: API_URL, useValue: publicUrl },
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
