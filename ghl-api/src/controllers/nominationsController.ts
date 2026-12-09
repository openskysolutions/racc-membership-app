/**
 * Nominations Controller
 * Handles nominations for Business of the Month and Customer Service Superstar awards
 * 
 * YEARLY VOTING CONFIGURATION:
 * - Change YEARLY_VOTING_MONTH constant below to set when yearly voting opens
 * - Value is 0-11 (0=January, 9=October, 11=December)
 * - System automatically includes 11 months of monthly winners
 * - Examples:
 *   - December (11): Includes Feb-Dec winners (11 months)
 *   - October (9): Includes Dec-Oct winners (11 months)
 */

import { Request, Response } from 'express';
import { ghlService } from '@/services/gohighlevel';
import { prisma } from '@/lib/prisma';

// Configuration: Yearly voting period
// Yearly voting runs September 21 - October 20
const YEARLY_VOTING_START_MONTH = 8; // September (0-indexed)
const YEARLY_VOTING_START_DAY = 21;
const YEARLY_VOTING_END_MONTH = 9; // October (0-indexed)
const YEARLY_VOTING_END_DAY = 20;

interface NominationRequest {
  type: 'business' | 'individual';
  category: 'business_of_month' | 'customer_service_superstar';
  name?: string;  // Individual's name (for customer service superstar)
  businessName: string;  // Business name
  reason: string;
}

interface VoteRequest {
  nominationId: number;
  voteValue: number;
  comment?: string;
}

export class NominationsController {
  /**
   * Helper: Convert user.id to number for Prisma queries
   */
  private getUserId(user: any): number {
    return typeof user.id === 'string' ? parseInt(user.id) : user.id;
  }

  /**
   * Create a new nomination
   * POST /nominations
   */
  async createNomination(req: Request, res: Response): Promise<Response> {
    try {
      const data: NominationRequest = req.body;

      // Validate required fields
      if (!data.type || !data.category || !data.businessName || !data.reason) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      // Create nomination - automatically approved for now
      const nomination = await prisma.nomination.create({
        data: {
          type: data.type,
          category: data.category,
          name: data.name,
          businessName: data.businessName,
          reason: data.reason,
          status: 'approved' // Auto-approve all nominations for now
        }
      });

      console.log(`✅ Nomination created: ${nomination.id} for ${nomination.businessName}`);

      return res.status(201).json({
        success: true,
        nomination
      });
    } catch (error: any) {
      console.error('❌ Error creating nomination:', error);
      return res.status(500).json({
        error: 'Failed to create nomination',
        details: error.message
      });
    }
  }

  /**
   * List all nominations (with optional filters)
   * GET /nominations
   */
  async listNominations(req: Request, res: Response): Promise<Response> {
    try {
      const { type, category, status, year, month, limit, offset, votingMonth } = req.query;

      const where: any = {};
      if (type) where.type = type;
      if (category) where.category = category;
      if (status) where.status = status;
      
      // Filter by year/month using createdAt date
      if (year || month) {
        const yearNum = year ? parseInt(year as string) : new Date().getFullYear();
        const monthNum = month ? parseInt(month as string) - 1 : 0; // JS months are 0-indexed
        
        if (month) {
          // Filter for specific month
          const startDate = new Date(yearNum, monthNum, 1);
          const endDate = new Date(yearNum, monthNum + 1, 0, 23, 59, 59, 999);
          where.createdAt = { gte: startDate, lte: endDate };
        } else {
          // Filter for entire year
          const startDate = new Date(yearNum, 0, 1);
          const endDate = new Date(yearNum, 11, 31, 23, 59, 59, 999);
          where.createdAt = { gte: startDate, lte: endDate };
        }
      }

      const parsedLimit = limit ? parseInt(limit as string) : 50;
      const parsedOffset = offset ? parseInt(offset as string) : 0;

      const [nominations, total] = await Promise.all([
        prisma.nomination.findMany({
          where,
          include: {
            votes: {
              include: {
                user: {
                  select: {
                    id: true,
                    email: true,
                    role: true
                  }
                }
              }
            }
          },
          orderBy: { createdAt: 'desc' },
          take: parsedLimit,
          skip: parsedOffset
        }),
        prisma.nomination.count({ where })
      ]);

      // Calculate vote statistics for each nomination, separated by vote type
      // If votingMonth filter is provided, only count votes from that voting month
      const nominationsWithStats = nominations.map(nom => {
        let monthlyVotes = nom.votes.filter(v => v.voteValue && v.voteType === 'monthly');
        const yearlyVotes = nom.votes.filter(v => v.voteValue && v.voteType === 'yearly');
        
        // Filter monthly votes by votingMonth if provided
        if (votingMonth) {
          monthlyVotes = monthlyVotes.filter(v => {
            return v.votingMonth === votingMonth;
          });
        }
        
        return {
          ...nom,
          voteCount: nom.votes.filter(v => v.voteValue).length, // Total votes
          monthlyVoteCount: monthlyVotes.length,
          yearlyVoteCount: yearlyVotes.length
        };
      });

      return res.json({
        nominations: nominationsWithStats,
        total,
        limit: parsedLimit,
        offset: parsedOffset
      });
    } catch (error: any) {
      console.error('❌ Error listing nominations:', error);
      return res.status(500).json({
        error: 'Failed to list nominations',
        details: error.message
      });
    }
  }

  /**
   * Get a single nomination by ID
   * GET /nominations/:id
   */
  async getNomination(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;

      const nomination = await prisma.nomination.findUnique({
        where: { id: parseInt(id) },
        include: {
          votes: {
            include: {
              user: {
                select: {
                  id: true,
                  email: true,
                  role: true
                }
              }
            }
          }
        }
      });

      if (!nomination) {
        return res.status(404).json({ error: 'Nomination not found' });
      }

      // Calculate vote statistics (count only true votes)
      const voteCount = nomination.votes.filter(v => v.voteValue).length;

      return res.json({
        ...nomination,
        voteCount
      });
    } catch (error: any) {
      console.error('❌ Error getting nomination:', error);
      return res.status(500).json({
        error: 'Failed to get nomination',
        details: error.message
      });
    }
  }

  /**
   * Helper: Calculate target month from voting month
   * Given a votingMonth (e.g., "2025-12"), calculate what month the vote was for
   * Voting month is the month when voting starts (on the 21st)
   * Target month is 2 months after voting month
   * Example: votingMonth "2025-12" -> targetMonth "2026-02" (February)
   */
  private calculateTargetMonthFromVotingMonth(votingMonth: string): string {
    const [year, month] = votingMonth.split('-').map(Number);
    // month is 1-12, convert to 0-11 for Date
    const votingDate = new Date(year, month - 1, 1);
    // Target is 2 months after voting month
    const targetDate = new Date(votingDate.getFullYear(), votingDate.getMonth() + 2, 1);
    return `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}`;
  }

  /**
   * Helper: Get voting period details for current month
   * Voting period: 21st of one month through 20th of next month
   * Voting is for the month AFTER the voting period ends
   * Example: Jan 21 - Feb 20 = voting for March awards
   * Monthly voting stops Sep 20 (last period: Aug 21 - Sep 20 for October)
   * Monthly voting paused: Sep 21 - Nov 20 (yearly voting happens Sep 21 - Oct 20)
   * Monthly voting resumes: Nov 21 - Dec 20 for January winners
   */
  private getVotingPeriodDetails(now: Date = new Date()) {
    const currentMonth = now.getMonth(); // 0-11
    const currentYear = now.getFullYear();
    const currentDay = now.getDate();
    
    // September 21 - November 20: Monthly voting is closed (yearly voting period)
    if (currentMonth === 8 && currentDay > 20) {
      // Sep 21-30: Monthly voting closed, yearly voting open
      return {
        canVote: false,
        votingMonth: null,
        targetMonth: null,
        deadline: null,
        error: 'Monthly voting is closed. Yearly voting is open September 21 - October 20.'
      };
    }
    
    if (currentMonth === 9 && currentDay <= 20) {
      // October 1-20: Monthly voting closed, yearly voting open
      return {
        canVote: false,
        votingMonth: null,
        targetMonth: null,
        deadline: null,
        error: 'Monthly voting is closed. Yearly voting is open through October 20.'
      };
    }
    
    if ((currentMonth === 9 && currentDay > 20) || (currentMonth === 10 && currentDay <= 20)) {
      // October 21-31 and November 1-20: Yearly voting has closed, monthly voting not yet resumed
      return {
        canVote: false,
        votingMonth: null,
        targetMonth: null,
        deadline: null,
        error: 'Monthly voting resumes November 21st.'
      };
    }
    
    // Determine which voting period we're in and what we're voting for
    let votingMonth: string;
    let targetMonth: string;
    let targetMonthDate: Date;
    let votingStartDate: Date;
    let votingEndDate: Date;
    
    if (currentDay >= 21) {
      // We're between 21st and end of month
      // Voting period: 21st of current month to 20th of next month
      // Target: month after the voting period ends (current + 2)
      votingMonth = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
      targetMonthDate = new Date(currentYear, currentMonth + 2, 1);
      targetMonth = `${targetMonthDate.getFullYear()}-${String(targetMonthDate.getMonth() + 1).padStart(2, '0')}`;
      
      votingStartDate = new Date(currentYear, currentMonth, 21, 0, 0, 0, 0);
      votingEndDate = new Date(currentYear, currentMonth + 1, 20, 23, 59, 59, 999);
    } else {
      // We're between 1st and 20th of month
      // This is the second half of last month's voting period
      // Voting period: 21st of previous month to 20th of current month
      // Target: month after the voting period ends (current + 1)
      const prevMonthDate = new Date(currentYear, currentMonth - 1, 1);
      votingMonth = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
      targetMonthDate = new Date(currentYear, currentMonth + 1, 1);
      targetMonth = `${targetMonthDate.getFullYear()}-${String(targetMonthDate.getMonth() + 1).padStart(2, '0')}`;
      
      votingStartDate = new Date(currentYear, currentMonth - 1, 21, 0, 0, 0, 0);
      votingEndDate = new Date(currentYear, currentMonth, 20, 23, 59, 59, 999);
    }
    
    // Check if target month is November (no November awards)
    const targetMonthNum = parseInt(targetMonth.split('-')[1]);
    if (targetMonthNum === 11) {
      return {
        canVote: false,
        votingMonth: null,
        targetMonth: null,
        deadline: null,
        error: 'Voting is not available for November awards'
      };
    }
    
    return {
      canVote: true,
      votingMonth,
      targetMonth,
      deadline: votingEndDate,
      currentMonth: currentMonth + 1 // 1-12
    };
  }

  /**
   * Helper: Get date range for viewing nominations
   */
  private getNominationDateRange(now: Date = new Date()) {
    const currentMonth = now.getMonth(); // 0-11
    const currentYear = now.getFullYear();
    
    const currentDay = now.getDate();

    let startDate: Date;

    // Nov 21 - Dec 20 is the voting cycle that picks the January winners, so every
    // nomination from July 1st forward is eligible. Monthly voting is closed
    // Sep 21 - Nov 20, so July-October nominations that never won a monthly award
    // would otherwise never get a vote.
    const inJanuaryWinnerCycle =
      (currentMonth === 10 && currentDay >= 21) || (currentMonth === 11 && currentDay <= 20);

    if (inJanuaryWinnerCycle) {
      startDate = new Date(currentYear, 6, 1); // July 1st
    } else if (currentMonth === 11 || currentMonth === 0 || currentMonth === 1) {
      // December (after the 20th), January, February - special period
      // Start from December 1st of appropriate year
      const decemberYear = currentMonth === 11 ? currentYear : currentYear - 1;
      startDate = new Date(decemberYear, 11, 1); // December 1st
    } else {
      // Regular period: 6 months back including current month
      startDate = new Date(currentYear, currentMonth - 5, 1);
    }

    // End date is end of current month
    const endDate = new Date(currentYear, currentMonth + 1, 0, 23, 59, 59, 999);
    
    return { startDate, endDate };
  }

  /**
   * Cast a vote on a nomination (board members only)
   * POST /nominations/:id/vote
   */
  async voteOnNomination(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;
      const { comment } = req.body;
      const user = (req as any).user;

      // Check if user is authenticated
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user is a board member, moderator, or admin
      if (user.role !== 'admin' && user.role !== 'moderator' && user.role !== 'board_member') {
        return res.status(403).json({ error: 'Only board members can vote on nominations' });
      }

      // Check voting period
      const votingPeriod = this.getVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.status(403).json({ error: votingPeriod.error });
      }

      // Check if nomination exists and get its category
      const nomination = await prisma.nomination.findUnique({
        where: { id: parseInt(id) }
      });

      if (!nomination) {
        return res.status(404).json({ error: 'Nomination not found' });
      }

      if (nomination.status !== 'approved') {
        return res.status(400).json({ error: 'Can only vote on approved nominations' });
      }

      // Parse userId to integer (it comes as string from JWT)
      const userId = parseInt(String(user.id));

      // Check if user already voted for this category in this voting month
      const existingVote = await prisma.vote.findFirst({
        where: {
          userId: userId,
          votingCategory: nomination.category,
          votingMonth: votingPeriod.votingMonth!,
          voteType: 'monthly'
        }
      });

      if (existingVote) {
        return res.status(400).json({ 
          error: 'You have already voted for this category this month',
          votedNominationId: existingVote.nominationId
        });
      }

      // Create vote
      const vote = await prisma.vote.create({
        data: {
          nominationId: parseInt(id),
          userId: userId,
          votingMonth: votingPeriod.votingMonth!,
          votingCategory: nomination.category,
          voteType: 'monthly',
          voteValue: true,
          comment
        }
      });

      console.log(`✅ Vote recorded: User ${user.id} voted for nomination ${id} (${nomination.category}) in ${votingPeriod.votingMonth}`);

      return res.json({
        success: true,
        vote,
        message: `Vote recorded for ${nomination.category} in ${votingPeriod.targetMonth}`
      });
    } catch (error: any) {
      console.error('❌ Error voting on nomination:', error);
      return res.status(500).json({
        error: 'Failed to record vote',
        details: error.message
      });
    }
  }

  /**
   * Get voting summary for a nomination
   * GET /nominations/:id/votes
   */
  async getVotes(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;

      const votes = await prisma.vote.findMany({
        where: { nominationId: parseInt(id) },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              role: true
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      });

      // Count only true votes (checkbox system)
      const voteCount = votes.filter(v => v.voteValue).length;

      return res.json({
        votes,
        voteCount
      });
    } catch (error: any) {
      console.error('❌ Error getting votes:', error);
      return res.status(500).json({
        error: 'Failed to get votes',
        details: error.message
      });
    }
  }

  /**
   * Search for businesses/contacts to nominate
   * GET /nominations/search
   */
  async searchNominees(req: Request, res: Response): Promise<Response> {
    try {
      const { query, type } = req.query;

      if (type === undefined) {
        return res.status(400).json({ error: 'Type is required' });
      }

      // Fetch members from the members service
      const { membersController } = require('@/controllers/membersController');
      
      // Get all members (this uses the cached members list)
      const mockReq = { query: { search: query || '' } } as any;
      const mockRes = {
        json: (data: any) => data,
        status: (code: number) => ({
          json: (data: any) => ({ status: code, ...data })
        })
      } as any;

      // Use the existing members controller to get members
      const membersData: any = await membersController.listMembers(mockReq, mockRes);
      const members = membersData.members || [];

      const queryStr = (query as string || '').toLowerCase();
      
      const results = members
        .filter((member: any) => {
          if (type === 'business') {
            // For businesses, only include members with a business name
            if (!member.businessName) return false;
            // If no query, return all businesses; otherwise filter
            return !queryStr || member.businessName.toLowerCase().includes(queryStr);
          } else {
            // For individuals, include all members
            const fullName = `${member.firstName || ''} ${member.lastName || ''}`.trim().toLowerCase();
            // If no query, return all individuals; otherwise filter
            return !queryStr || fullName.includes(queryStr);
          }
        })
        .map((member: any) => ({
          id: member.id,
          name: type === 'business'
            ? member.businessName
            : `${member.firstName} ${member.lastName}`,
          businessName: member.businessName,
          email: member.email,
          phone: member.phone
        }));

      return res.json({ results });
    } catch (error: any) {
      console.error('❌ Error searching nominees:', error);
      return res.status(500).json({
        error: 'Failed to search nominees',
        details: error.message
      });
    }
  }

  /**
   * Update nomination status (admin only)
   * PATCH /nominations/:id/status
   */
  async updateStatus(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;
      const { status } = req.body;
      const user = (req as any).user;

      // Check if user is admin
      if (!user || user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      // Validate status
      if (!['pending', 'approved', 'rejected'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }

      const nomination = await prisma.nomination.update({
        where: { id: parseInt(id) },
        data: { status }
      });

      return res.json({ success: true, nomination });
    } catch (error: any) {
      console.error('❌ Error updating nomination status:', error);
      return res.status(500).json({
        error: 'Failed to update nomination status',
        details: error.message
      });
    }
  }

  /**
   * Mark/unmark nomination as winner (admin only)
   * PATCH /nominations/:id/winner
   */
  async updateWinner(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;
      const { isWinner, winnerMonth, winnerYear } = req.body;
      const user = (req as any).user;

      // Check if user is admin
      if (!user || user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      // Validate isWinner
      if (typeof isWinner !== 'boolean') {
        return res.status(400).json({ error: 'isWinner must be a boolean' });
      }

      const nomination = await prisma.nomination.update({
        where: { id: parseInt(id) },
        data: { 
          isWinner,
          winnerMonth: isWinner ? winnerMonth || null : null,
          winnerYear: isWinner ? winnerYear || null : null
        }
      });

      return res.json({ success: true, nomination });
    } catch (error: any) {
      console.error('❌ Error updating nomination winner status:', error);
      return res.status(500).json({
        error: 'Failed to update nomination winner status',
        details: error.message
      });
    }
  }

  /**
   * Delete a nomination (admin only)
   * DELETE /nominations/:id
   */
  async deleteNomination(req: Request, res: Response): Promise<Response> {
    try {
      const { id } = req.params;
      const user = (req as any).user;

      // Check if user is admin
      if (!user || user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const nominationId = parseInt(id);
      if (isNaN(nominationId)) {
        return res.status(400).json({ error: 'Invalid nomination ID' });
      }

      // Delete votes first due to foreign key constraint
      await prisma.vote.deleteMany({ where: { nominationId } });
      await prisma.nomination.delete({ where: { id: nominationId } });

      console.log(`🗑️ Nomination ${nominationId} deleted by admin ${user.id}`);

      return res.json({ success: true, message: 'Nomination deleted successfully' });
    } catch (error: any) {
      if (error.code === 'P2025') {
        return res.status(404).json({ error: 'Nomination not found' });
      }
      console.error('❌ Error deleting nomination:', error);
      return res.status(500).json({
        error: 'Failed to delete nomination',
        details: error.message
      });
    }
  }

  /**
   * Get nominations available for voting in the current period
   * GET /nominations/voting
   */
  async getVotingNominations(req: Request, res: Response): Promise<Response> {
    try {
      const user = (req as any).user;

      // Check if user is authenticated
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user is a board member, moderator, or admin
      if (user.role !== 'admin' && user.role !== 'moderator' && user.role !== 'board_member') {
        return res.status(403).json({ error: 'Only board members can access voting' });
      }

      // Check voting period
      const votingPeriod = this.getVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.status(403).json({ 
          error: votingPeriod.error,
          canVote: false
        });
      }

      // Get date range for nominations
      const { startDate, endDate } = this.getNominationDateRange();

      // Get approved nominations in the date range
      // Exclude nominations that have already won a monthly award
      const nominations = await prisma.nomination.findMany({
        where: {
          status: 'approved',
          createdAt: {
            gte: startDate,
            lte: endDate
          },
          NOT: {
            AND: [
              { isWinner: true },
              { winnerMonth: { not: null } }
            ]
          }
        },
        include: {
          votes: {
            where: {
              votingMonth: votingPeriod.votingMonth!
            },
            select: {
              id: true,
              userId: true,
              voteValue: true
            }
          }
        },
        orderBy: [
          { category: 'asc' },
          { createdAt: 'desc' }
        ]
      });

      // Separate by category
      const businessNominations = nominations.filter(n => n.category === 'business_of_month');
      const superstarNominations = nominations.filter(n => n.category === 'customer_service_superstar');

      return res.json({
        canVote: true,
        votingMonth: votingPeriod.votingMonth,
        targetMonth: votingPeriod.targetMonth,
        deadline: votingPeriod.deadline,
        businessOfMonth: businessNominations.map(n => ({
          ...n,
          voteCount: n.votes.filter(v => v.voteValue).length
        })),
        customerServiceSuperstar: superstarNominations.map(n => ({
          ...n,
          voteCount: n.votes.filter(v => v.voteValue).length
        }))
      });
    } catch (error: any) {
      console.error('❌ Error getting voting nominations:', error);
      return res.status(500).json({
        error: 'Failed to get voting nominations',
        details: error.message
      });
    }
  }

  /**
   * Get user's voting status for the current period
   * GET /nominations/voting/status
   */
  async getVotingStatus(req: Request, res: Response): Promise<Response> {
    try {
      const user = (req as any).user;

      // Check if user is authenticated
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user is a board member, moderator, or admin
      if (user.role !== 'admin' && user.role !== 'moderator' && user.role !== 'board_member') {
        return res.status(403).json({ error: 'Only board members can access voting' });
      }

      // Check voting period
      const votingPeriod = this.getVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.json({ 
          canVote: false,
          error: votingPeriod.error,
          hasVoted: {
            business_of_month: false,
            customer_service_superstar: false
          }
        });
      }

      const userId = parseInt(String(user.id));

      // Check if user has voted for each category
      const votes = await prisma.vote.findMany({
        where: {
          userId: Number(userId),
          votingMonth: votingPeriod.votingMonth!,
          voteType: 'monthly'
        },
        include: {
          nomination: {
            select: {
              id: true,
              businessName: true,
              name: true,
              category: true
            }
          }
        }
      });

      const businessVote = votes.find(v => v.votingCategory === 'business_of_month');
      const superstarVote = votes.find(v => v.votingCategory === 'customer_service_superstar');

      return res.json({
        canVote: true,
        votingMonth: votingPeriod.votingMonth,
        targetMonth: votingPeriod.targetMonth,
        deadline: votingPeriod.deadline,
        hasVoted: {
          business_of_month: !!businessVote,
          customer_service_superstar: !!superstarVote
        },
        votes: {
          business_of_month: businessVote ? {
            nominationId: businessVote.nominationId,
            businessName: businessVote.nomination.businessName,
            votedAt: businessVote.createdAt,
            targetMonth: this.calculateTargetMonthFromVotingMonth(businessVote.votingMonth)
          } : null,
          customer_service_superstar: superstarVote ? {
            nominationId: superstarVote.nominationId,
            name: superstarVote.nomination.name,
            businessName: superstarVote.nomination.businessName,
            votedAt: superstarVote.createdAt,
            targetMonth: this.calculateTargetMonthFromVotingMonth(superstarVote.votingMonth)
          } : null
        }
      });
    } catch (error: any) {
      console.error('❌ Error getting voting status:', error);
      return res.status(500).json({
        error: 'Failed to get voting status',
        details: error.message
      });
    }
  }

  /**
   * Helper: Get yearly voting period details
   * Yearly voting runs September 21 - October 20 and is open to all chamber members
   */
  private getYearlyVotingPeriodDetails(now: Date = new Date()) {
    const currentMonth = now.getMonth(); // 0-11
    const currentYear = now.getFullYear();
    const currentDay = now.getDate();
    
    // Check if we're in the yearly voting window
    // September 21 - October 20
    const inSeptember = currentMonth === 8 && currentDay >= 21; // Sep 21-30
    const inOctober = currentMonth === 9 && currentDay <= 20; // Oct 1-20
    
    if (!inSeptember && !inOctober) {
      return {
        canVote: false,
        votingYear: null,
        error: 'Yearly voting is only available September 21 - October 20'
      };
    }
    
    return {
      canVote: true,
      votingYear: currentYear,
      deadline: new Date(currentYear, 9, 20, 23, 59, 59, 999) // Oct 20
    };
  }

  /**
   * Get monthly winners (nominees with highest votes) from Jan-Oct for yearly voting
   */
  async getYearlyVotingNominations(req: Request, res: Response) {
    try {
      const user = req.user;
      
      // Check if user is authenticated
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user has active membership (active tag and membership tier)
      // This is verified during authentication, so we just need to check the status
      if (user.status !== 'active') {
        return res.status(403).json({ error: 'Active membership with a membership tier is required to access yearly voting' });
      }

      // Check yearly voting period
      const votingPeriod = this.getYearlyVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.json({ 
          canVote: false,
          error: votingPeriod.error
        });
      }

      const currentYear = votingPeriod.votingYear!;
      
      // Calculate which months to include for yearly voting:
      // We want 10 months of winners: January through October
      // (No November awards, and December is being voted on during yearly voting period)
      const monthlyWinners: any = {
        business_of_month: [],
        customer_service_superstar: []
      };

      // Include winners from January (1) through October (10) of current year
      for (let targetMonth = 1; targetMonth <= 10; targetMonth++) {
        const winnerMonthStr = `${currentYear}-${String(targetMonth).padStart(2, '0')}`;

        // Get the admin-designated winner for each category this month
        for (const category of ['business_of_month', 'customer_service_superstar']) {
          const winner = await prisma.nomination.findFirst({
            where: {
              category: category,
              status: 'approved',
              isWinner: true,
              winnerMonth: winnerMonthStr
            },
            include: {
              votes: {
                where: {
                  votingMonth: winnerMonthStr,
                  votingCategory: category,
                  voteType: 'monthly',
                  voteValue: true
                }
              }
            }
          });

          if (winner) {
            monthlyWinners[category].push({
              id: winner.id,
              name: winner.name,
              businessName: winner.businessName,
              reason: winner.reason,
              category: winner.category,
              monthlyVoteCount: winner.votes.length,
              winningMonth: targetMonth,
              votingMonth: winnerMonthStr,
              createdAt: winner.createdAt
            });
          }
        }
      }

      return res.json({
        canVote: true,
        votingYear: currentYear,
        deadline: votingPeriod.deadline,
        nominations: monthlyWinners
      });
    } catch (error: any) {
      console.error('❌ Error getting yearly voting nominations:', error);
      return res.status(500).json({
        error: 'Failed to get yearly voting nominations',
        details: error.message
      });
    }
  }

  /**
   * Get yearly voting status for current user
   */
  async getYearlyVotingStatus(req: Request, res: Response) {
    try {
      const user = req.user;
      
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user has active membership (active tag and membership tier)
      // This is verified during authentication, so we just need to check the status
      if (user.status !== 'active') {
        return res.status(403).json({ error: 'Active membership with a membership tier is required to access yearly voting' });
      }

      // Check yearly voting period
      const votingPeriod = this.getYearlyVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.json({ 
          canVote: false,
          error: votingPeriod.error
        });
      }

      const votingYear = String(votingPeriod.votingYear);
      const userId = this.getUserId(user);

      // Get user's yearly votes
      const votes = await prisma.vote.findMany({
        where: {
          userId: userId,
          votingMonth: votingYear, // For yearly votes, store year in votingMonth field
          voteType: 'yearly'
        },
        include: {
          nomination: true
        }
      });

      const businessVote = votes.find(v => v.votingCategory === 'business_of_month');
      const superstarVote = votes.find(v => v.votingCategory === 'customer_service_superstar');

      return res.json({
        canVote: true,
        votingYear: votingPeriod.votingYear,
        deadline: votingPeriod.deadline,
        hasVoted: {
          business_of_month: !!businessVote,
          customer_service_superstar: !!superstarVote
        },
        votes: {
          business_of_month: businessVote ? {
            nominationId: businessVote.nominationId,
            businessName: businessVote.nomination.businessName,
            votedAt: businessVote.createdAt
          } : null,
          customer_service_superstar: superstarVote ? {
            nominationId: superstarVote.nominationId,
            name: superstarVote.nomination.name,
            businessName: superstarVote.nomination.businessName,
            votedAt: superstarVote.createdAt
          } : null
        }
      });
    } catch (error: any) {
      console.error('❌ Error getting yearly voting status:', error);
      return res.status(500).json({
        error: 'Failed to get yearly voting status',
        details: error.message
      });
    }
  }

  /**
   * Submit a yearly vote on a nomination
   */
  async voteOnYearlyNomination(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const nominationId = parseInt(id);
      const user = req.user;

      // Check if user is authenticated
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Check if user has active membership (active tag and membership tier)
      // This is verified during authentication, so we just need to check the status
      if (user.status !== 'active') {
        return res.status(403).json({ error: 'Active membership with a membership tier is required to vote on yearly winners' });
      }

      // Check yearly voting period
      const votingPeriod = this.getYearlyVotingPeriodDetails();
      if (!votingPeriod.canVote) {
        return res.status(403).json({ error: votingPeriod.error });
      }

      // Get the nomination
      const nomination = await prisma.nomination.findUnique({
        where: { id: nominationId }
      });

      if (!nomination) {
        return res.status(404).json({ error: 'Nomination not found' });
      }

      const votingYear = String(votingPeriod.votingYear);
      const votingCategory = nomination.category;
      const userId = this.getUserId(user);

      // Check if user has already voted for this category this year
      const existingVote = await prisma.vote.findFirst({
        where: {
          userId: userId,
          votingMonth: votingYear, // Store year in votingMonth for yearly votes
          votingCategory: votingCategory,
          voteType: 'yearly'
        }
      });

      if (existingVote) {
        return res.status(400).json({
          error: 'You have already voted for this category this year',
          votedFor: {
            nominationId: existingVote.nominationId
          }
        });
      }

      // Create the vote
      const vote = await prisma.vote.create({
        data: {
          nominationId,
          userId: userId,
          votingMonth: votingYear,
          votingCategory,
          voteType: 'yearly',
          voteValue: true
        },
        include: {
          nomination: true
        }
      });

      return res.status(201).json({
        message: 'Yearly vote submitted successfully',
        vote: {
          id: vote.id,
          nominationId: vote.nominationId,
          businessName: vote.nomination.businessName,
          name: vote.nomination.name,
          votingYear: votingYear,
          category: votingCategory
        }
      });
    } catch (error: any) {
      console.error('❌ Error submitting yearly vote:', error);
      return res.status(500).json({
        error: 'Failed to submit yearly vote',
        details: error.message
      });
    }
  }

  /**
   * Get previous yearly winners (for display outside voting period)
   */
  async getYearlyWinners(req: Request, res: Response) {
    try {
      const { year } = req.query;
      const targetYear = year ? parseInt(year as string) : new Date().getFullYear() - 1;

      const yearStr = String(targetYear);

      // Get winners for each category
      const winners: any = {
        business_of_month: null,
        customer_service_superstar: null,
        year: targetYear
      };

      for (const category of ['business_of_month', 'customer_service_superstar']) {
        const winner = await prisma.nomination.findFirst({
          where: {
            category: category,
            status: 'approved'
          },
          include: {
            votes: {
              where: {
                votingMonth: yearStr,
                votingCategory: category,
                voteType: 'yearly',
                voteValue: true
              }
            }
          },
          orderBy: {
            votes: {
              _count: 'desc'
            }
          }
        });

        if (winner && winner.votes.length > 0) {
          winners[category] = {
            id: winner.id,
            name: winner.name,
            businessName: winner.businessName,
            reason: winner.reason,
            voteCount: winner.votes.length,
            createdAt: winner.createdAt
          };
        }
      }

      return res.json(winners);
    } catch (error: any) {
      console.error('❌ Error getting yearly winners:', error);
      return res.status(500).json({
        error: 'Failed to get yearly winners',
        details: error.message
      });
    }
  }
}

export const nominationsController = new NominationsController();
