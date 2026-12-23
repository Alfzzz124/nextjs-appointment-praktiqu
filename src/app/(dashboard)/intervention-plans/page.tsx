// src/app/(dashboard)/intervention-plans/page.tsx
import { PrismaClient, Prisma } from '@prisma/client';
import Link from 'next/link';
import { requirePageRole } from '@/lib/auth/page-guard';

// Force dynamic rendering - database tables may not exist during build
export const dynamic = 'force-dynamic';

const prisma = new PrismaClient();

type PlanWithItems = Prisma.InterventionPlanGetPayload<{ include: { items: true } }>;

export default async function InterventionPlansPage() {
  // These plans are not scoped to a clinic or a professional, so only a super admin may
  // see them here. Everyone else uses the scoped /api/v1 routes.
  await requirePageRole(['SUPER_ADMIN'], '/intervention-plans');

  let plans: PlanWithItems[] = [];

  try {
    plans = await prisma.interventionPlan.findMany({
      include: { items: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  } catch {
    // Database tables may not exist yet
  }
  return (
    <div className="p-6">
      <header className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Intervention Plans</h1>
        <Link href="/intervention-plans/new" className="rounded bg-primary-600 px-3 py-2 text-white">
          New Plan
        </Link>
      </header>
      {plans.length === 0 ? (
        <p className="text-gray-500">No plans yet.</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b">
              <th className="text-left py-2">Client ID</th>
              <th className="text-left py-2">Status</th>
              <th className="text-left py-2">Items</th>
              <th className="text-left py-2">Created</th>
              <th className="text-left py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {plans.map((plan) => (
              <tr key={plan.id} className="border-b">
                <td className="py-2">{plan.clientId}</td>
                <td className="py-2">{plan.status}</td>
                <td className="py-2">{plan.items.length}</td>
                <td className="py-2">{plan.createdAt.toLocaleDateString()}</td>
                <td className="py-2">
                  <Link href={`/intervention-plans/${plan.id}`} className="text-primary-600 hover:underline">
                    View
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}