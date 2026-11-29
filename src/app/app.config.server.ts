import {
  ApplicationConfig,
  inject,
  mergeApplicationConfig,
  provideAppInitializer,
  TransferState,
} from '@angular/core';
import { provideServerRendering } from '@angular/ssr';
import { appConfig } from './app.config';
import { API_URL, API_URL_STATE } from './core/app';

const publicUrl = process.env['API_URL'];
if (!publicUrl) {
  throw new Error('API_URL environment variable is not set');
}

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(),
    provideAppInitializer(() => inject(TransferState).set(API_URL_STATE, publicUrl)),
    { provide: API_URL, useValue: publicUrl },
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
