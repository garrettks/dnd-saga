import { Router } from 'express';
import authRouter from './auth';
import campaignsRouter from './campaigns'; // mounts all /campaigns/* routes including sub-routers
import rulesRouter from './rules';

export const router = Router();

router.use('/auth', authRouter);
router.use('/campaigns', campaignsRouter);
router.use('/rules', rulesRouter);
