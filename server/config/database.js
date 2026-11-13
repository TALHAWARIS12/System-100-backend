const { Sequelize } = require('sequelize');
const logger = require('../utils/logger');
const pg = require('pg');

const poolConfig = {
  max: parseInt(process.env.DB_POOL_MAX, 10) || 5,
  min: 0,
  acquire: 30000,
  idle: 10000,
  evict: 10000
};

const sslDialectOptions = (useSsl) =>
  useSsl
    ? {
        ssl: {
          require: true,
          rejectUnauthorized: false
        }
      }
    : {};

const getSequelizeInstance = () => {
  if (process.env.DATABASE_URL) {
    try {
      const dbUrl = new URL(process.env.DATABASE_URL);
      const database = dbUrl.pathname.replace(/^\//, '') || 'neondb';
      const username = String(decodeURIComponent(dbUrl.username || ''));
      const password = String(decodeURIComponent(dbUrl.password || ''));
      const useSsl =
        process.env.DB_SSL !== 'false' &&
        (dbUrl.searchParams.get('sslmode') !== 'disable' ||
          dbUrl.hostname.includes('neon.tech') ||
          process.env.NODE_ENV === 'production');

      return new Sequelize(database, username, password, {
        host: dbUrl.hostname,
        port: parseInt(dbUrl.port, 10) || 5432,
        dialect: 'postgres',
        dialectModule: pg,
        logging: false,
        pool: poolConfig,
        dialectOptions: sslDialectOptions(useSsl)
      });
    } catch (err) {
      logger.error('Invalid DATABASE_URL:', err.message);
      throw new Error(`Invalid DATABASE_URL configuration: ${err.message}`);
    }
  }

  if (process.env.DB_HOST) {
    const useSsl = process.env.DB_SSL === 'true' || process.env.NODE_ENV === 'production';
    return new Sequelize(
      process.env.DB_NAME || 'trading_platform',
      process.env.DB_USER || 'postgres',
      process.env.DB_PASSWORD || '',
      {
        host: process.env.DB_HOST,
        port: parseInt(process.env.DB_PORT, 10) || 5432,
        dialect: 'postgres',
        dialectModule: pg,
        logging: false,
        pool: poolConfig,
        dialectOptions: sslDialectOptions(useSsl)
      }
    );
  }

  throw new Error('DATABASE_URL environment variable is not set. Please configure DATABASE_URL in Render or .env.');
};

const sequelize = getSequelizeInstance();

module.exports = { sequelize };
