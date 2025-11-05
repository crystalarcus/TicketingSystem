const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
require('dotenv').config();


const pool = mysql.createPool({
host: process.env.DB_HOST || '127.0.0.1',
user: process.env.DB_USER || 'root',
password: process.env.DB_PASSWORD || '',
database: process.env.DB_NAME || 'cinema_db',
port: parseInt(process.env.DB_PORT || '3306', 10),
waitForConnections: true,
connectionLimit: 10,
queueLimit: 0
});


module.exports = {
pool
};